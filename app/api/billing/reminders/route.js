import crypto from "node:crypto";
import { Resend } from "resend";
import { connectDB } from "@/app/lib/mongodb";
import {
  Workspace,
  Subscription,
  SubscriptionReminder,
} from "@/app/models/Billing";
import User from "@/app/models/User";
import { billingMode } from "@/app/lib/billing/paystack";

const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_DAYS = new Set([10, 5, 3, 0]);

function lagosDayNumber(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return Math.floor(
    Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)) /
      DAY_MS,
  );
}

function authorized(request) {
  const expected = process.env.CRON_SECRET;
  const supplied = request.headers
    .get("authorization")
    ?.replace(/^Bearer /i, "") || "";
  return Boolean(
    expected &&
      expected.length >= 32 &&
      Buffer.byteLength(expected) === Buffer.byteLength(supplied) &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)),
  );
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      character
    ],
  );
}

function formatDate(date) {
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "long",
    timeZone: "Africa/Lagos",
  }).format(date);
}

async function sendReminder({
  subscription,
  user,
  daysLeft,
  periodEnd,
  resend,
  from,
  billingUrl,
}) {
  const planName = subscription.plan?.label || "Smart QR premium";
  const safeName = escapeHtml(user.name);
  const safePlanName = escapeHtml(planName);
  const expiryDate = formatDate(periodEnd);
  const dayText = daysLeft === 0 ? "today" : `${daysLeft} days`;
  const subject = daysLeft === 0 ? `${planName} expires today` : `${planName} expires in ${dayText}`;
  const text = [
    `Hi ${user.name},`,
    "",
    `Your ${planName} subscription expires on ${expiryDate}.`,
    daysLeft === 0
      ? "Your subscription expires today."
      : `There are ${dayText} left in your subscription.`,
    "Renew your subscription to keep your premium features active.",
    "",
    `Manage your subscription: ${billingUrl}`,
    "",
    "If you have already renewed, you can ignore this reminder.",
  ].join("\n");
  const { error } = await resend.emails.send({
    from,
    to: [user.email],
    subject,
    text,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f172a"><div style="padding:28px;border:1px solid #e2e8f0;border-radius:16px"><p style="color:#16a34a;font-weight:700">SMART QR</p><h2>${daysLeft === 0 ? "Your subscription expires today" : "Your subscription expires soon"}</h2><p>Hi ${safeName},</p><p>Your <strong>${safePlanName}</strong> subscription expires on <strong>${expiryDate}</strong>. ${daysLeft === 0 ? "It expires today." : `There are ${dayText} left.`}</p><p>Renew to keep your premium features active.</p><p><a href="${escapeHtml(billingUrl)}" style="display:inline-block;padding:12px 18px;background:#16a34a;color:white;text-decoration:none;border-radius:8px">Manage subscription</a></p><p style="color:#64748b;font-size:13px">If you have already renewed, you can ignore this reminder.</p></div></div>`,
  });
  if (error) throw new Error(error.message || "Resend failed to send reminder");
}

export const runtime = "nodejs";
export const GET = POST;

export async function POST(request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM?.trim();
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.QR_PUBLIC_ORIGIN ||
    ""
  )
    .trim()
    .replace(/\/$/, "");
  if (!apiKey || !from || !appUrl)
    return Response.json(
      { error: "Reminder email configuration is incomplete." },
      { status: 503 },
    );

  await connectDB();
  await SubscriptionReminder.init();
  const now = new Date();
  const windowStart = new Date(now.getTime() - DAY_MS);
  const windowEnd = new Date(now.getTime() + 11 * DAY_MS);
  const mode = billingMode();
  const resend = new Resend(apiKey);
  const billingUrl = `${appUrl}/dashboard/billing`;
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  const cursor = Subscription.find({
    mode,
    status: "active",
    paidThrough: { $gte: windowStart, $lte: windowEnd },
  })
    .select("workspaceId paidThrough plan")
    .sort({ paidThrough: 1 })
    .cursor();

  for await (const subscription of cursor) {
    const periodEnd = new Date(subscription.paidThrough);
    const daysLeft = lagosDayNumber(periodEnd) - lagosDayNumber(now);
    if (!REMINDER_DAYS.has(daysLeft)) continue;
    const key = `${subscription._id}:${periodEnd.toISOString()}:${daysLeft}`;
    let claim;
    try {
      claim = await SubscriptionReminder.create({
        key,
        subscriptionId: subscription._id,
        mode,
        periodEnd,
        daysLeft,
        status: "pending",
      });
    } catch (error) {
      if (error.code === 11000) {
        skipped++;
        continue;
      }
      throw error;
    }

    try {
      const workspace = await Workspace.findById(subscription.workspaceId)
        .select("ownerId")
        .lean();
      const user =
        workspace &&
        (await User.findById(workspace.ownerId).select("name email").lean());
      if (!user?.email) {
        await SubscriptionReminder.deleteOne({ _id: claim._id });
        skipped++;
        continue;
      }
      await sendReminder({
        subscription,
        user,
        daysLeft,
        periodEnd,
        resend,
        from,
        billingUrl,
      });
      await SubscriptionReminder.updateOne(
        { _id: claim._id },
        { status: "sent", sentAt: new Date() },
      );
      sent++;
    } catch (error) {
      await SubscriptionReminder.deleteOne({ _id: claim._id });
      failed++;
      console.error("Subscription reminder failed:", {
        subscriptionId: String(subscription._id),
        message: error instanceof Error ? error.message : "Unknown email error",
      });
    }
  }

  return Response.json({ sent, skipped, failed });
}
