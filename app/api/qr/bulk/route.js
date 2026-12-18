import crypto from "node:crypto";
import mongoose from "mongoose";
import { premiumGate } from "@/app/lib/billing/access";
import QRCode from "@/app/models/QrCode";
import Folder from "@/app/models/Folder";
import Scan from "@/app/models/Scan";
import ScanVisitor from "@/app/models/ScanVisitor";
import { connectDB } from "@/app/lib/mongodb";
import { getAuthenticatedUser } from "@/app/lib/auth";
import { allowAttempt } from "@/app/lib/rate-limit";
import { applyQrBody, serializeQr, publicOrigin } from "@/app/lib/qr-service";
import { BULK_TYPES, BULK_LIMIT } from "@/lib/bulk-qr";
import { customDomainOrigin } from "@/app/lib/custom-domain";

async function actionContext() {
  const user = await getAuthenticatedUser();
  if (!user)
    return {
      response: Response.json(
        { message: "Authentication required" },
        { status: 401 },
      ),
    };
  if (user.suspended)
    return {
      response: Response.json(
        { message: "This account is suspended. Contact support." },
        { status: 403 },
      ),
    };
  await connectDB();
  const gate = await premiumGate(user.userId);
  return gate ? { response: gate } : { user };
}

function validIds(ids) {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= 1000 &&
    ids.every(
      (id) => typeof id === "string" && mongoose.isValidObjectId(id),
    ) &&
    new Set(ids).size === ids.length
  );
}

export async function PATCH(request) {
  try {
    const { user, response } = await actionContext();
    if (response) return response;
    const body = await request.json();
    if (body.action === "status") {
      const { ids, status } = body;
      if (!validIds(ids) || !["active", "paused"].includes(status))
        return Response.json(
          { message: "Select up to 1,000 QR codes and choose active or paused." },
          { status: 400 },
        );
      const ownedCount = await QRCode.countDocuments({
        _id: { $in: ids },
        userId: user.userId,
      });
      if (ownedCount !== ids.length)
        return Response.json(
          { message: "One or more selected QR codes were not found." },
          { status: 404 },
        );
      await QRCode.updateMany(
        { _id: { $in: ids }, userId: user.userId },
        { $set: { status } },
      );
      return Response.json({ success: true, updatedCount: ids.length, status });
    }
    if (body.action === "folder-status") {
      const { folderId, status } = body;
      if (
        typeof folderId !== "string" ||
        !mongoose.isValidObjectId(folderId) ||
        !["active", "paused"].includes(status)
      )
        return Response.json({ message: "Choose a valid folder and status." }, { status: 400 });
      if (!(await Folder.exists({ _id: folderId, userId: user.userId })))
        return Response.json({ message: "Folder not found." }, { status: 404 });
      const result = await QRCode.updateMany(
        { folderId, userId: user.userId },
        { $set: { status } },
      );
      return Response.json({ success: true, updatedCount: result.modifiedCount, status });
    }
    const { ids, folderId: destination } = body;
    if (!validIds(ids))
      return Response.json(
        { message: "Select between 1 and 1,000 unique QR codes." },
        { status: 400 },
      );

    const folderId = destination || null;
    if (
      folderId &&
      (typeof folderId !== "string" ||
        !mongoose.isValidObjectId(folderId) ||
        !(await Folder.exists({ _id: folderId, userId: user.userId })))
    )
      return Response.json({ message: "Folder not found." }, { status: 404 });

    const ownedCount = await QRCode.countDocuments({
      _id: { $in: ids },
      userId: user.userId,
    });
    if (ownedCount !== ids.length)
      return Response.json(
        { message: "One or more selected QR codes were not found." },
        { status: 404 },
      );

    await QRCode.updateMany(
      { _id: { $in: ids }, userId: user.userId },
      { $set: { folderId } },
    );
    return Response.json({ success: true, movedCount: ids.length, folderId });
  } catch (error) {
    return Response.json(
      { message: error.message || "Could not move selected QR codes." },
      { status: 400 },
    );
  }
}

export async function DELETE(request) {
  try {
    const { user, response } = await actionContext();
    if (response) return response;
    const { ids } = await request.json();
    if (!validIds(ids))
      return Response.json(
        { message: "Select between 1 and 1,000 unique QR codes." },
        { status: 400 },
      );

    const ownedCodes = await QRCode.find({
      _id: { $in: ids },
      userId: user.userId,
    })
      .select("_id")
      .lean();
    if (ownedCodes.length !== ids.length)
      return Response.json(
        { message: "One or more selected QR codes were not found." },
        { status: 404 },
      );

    const ownedIds = ownedCodes.map((code) => code._id);
    await Scan.deleteMany({ qrCodeId: { $in: ownedIds } });
    await ScanVisitor.deleteMany({ qrCodeId: { $in: ownedIds } });
    const deleted = await QRCode.deleteMany({
      _id: { $in: ownedIds },
      userId: user.userId,
    });
    return Response.json({ success: true, deletedCount: deleted.deletedCount });
  } catch (error) {
    return Response.json(
      { message: error.message || "Could not delete selected QR codes." },
      { status: 400 },
    );
  }
}

// Creates up to BULK_LIMIT codes of one type. Each row is validated and saved
// on its own, so one bad row doesn't block the rest.
export async function POST(request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user)
      return Response.json(
        { message: "Authentication required" },
        { status: 401 },
      );
    if (user.suspended)
      return Response.json(
        { message: "This account is suspended. Contact support." },
        { status: 403 },
      );
    await connectDB();
    const gate = await premiumGate(user.userId);
    if (gate) return gate;
    if (!(await allowAttempt(`qr-bulk:${user.userId}`, 20)))
      return Response.json(
        { message: "Too many bulk uploads. Please wait before trying again." },
        { status: 429 },
      );
    const { type, folderId, design, rows } = await request.json();
    if (!BULK_TYPES.includes(type))
      return Response.json(
        { message: "This QR type can't be created in bulk." },
        { status: 400 },
      );
    if (!Array.isArray(rows) || !rows.length || rows.length > BULK_LIMIT)
      return Response.json(
        { message: `Send between 1 and ${BULK_LIMIT} rows.` },
        { status: 400 },
      );
    const customOrigin = customDomainOrigin(
      user.customDomain,
      user.customDomainVerifiedAt,
    );
    const origin = customOrigin || publicOrigin(request);
    const results = [];
    for (const row of rows) {
      try {
        const qr = new QRCode({
          userId: user.userId,
          shortCode: crypto.randomBytes(9).toString("base64url"),
          publicOrigin: origin,
        });
        await applyQrBody(
          qr,
          { name: row?.name, type, content: row?.content, folderId, design },
          user.userId,
        );
        await qr.save();
        results.push({ ok: true, qrCode: serializeQr(qr, customOrigin) });
      } catch (e) {
        results.push({
          ok: false,
          message:
            e.code === 11000 ? "Please try again." : e.message || "Could not save.",
        });
      }
    }
    return Response.json({ success: true, results });
  } catch (e) {
    return Response.json(
      { message: e.message || "Could not create QR codes." },
      { status: 400 },
    );
  }
}
