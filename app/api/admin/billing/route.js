import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import User from "@/app/models/User";
import QRCode from "@/app/models/QrCode";
import {
  Workspace,
  Subscription,
  Order,
  Commission,
  Withdrawal,
  WebhookEvent,
  PlanVersion,
  BillingSettings,
  AuditLog,
  Invoice,
} from "@/app/models/Billing";
import {
  requireAdmin,
  sameOrigin,
  billingError,
  BillingError,
  settings,
  plans,
} from "@/app/lib/billing/access";
import { billingMode, paystack } from "@/app/lib/billing/paystack";
import { fulfill, cancelRenewal, transaction } from "@/app/lib/billing/service";
import { processEvent } from "@/app/lib/billing/events";
import {
  approveWithdrawal,
  rejectWithdrawal,
  reconcileWithdrawal,
} from "@/app/lib/billing/withdrawals";
import { allowAttempt } from "@/app/lib/rate-limit";
import { PLANS } from "@/lib/billing-rules";
import SiteContent from "@/app/models/SiteContent";
import { getSiteContent } from "@/app/lib/site-content";
import { normalizeSiteContent } from "@/lib/site-content";
import crypto from "node:crypto";
import {
  newInvoiceToken,
  invoiceUrlFor,
  sendInvoiceEmail,
} from "@/app/lib/billing/invoices";
const resources = {
  users: User,
  workspaces: Workspace,
  subscriptions: Subscription,
  orders: Order,
  commissions: Commission,
  withdrawals: Withdrawal,
  events: WebhookEvent,
  audit: AuditLog,
  invoices: Invoice,
};
export async function GET(request) {
  try {
    const actor = await requireAdmin();
    const mode = billingMode();
    const url = new URL(request.url);
    const resource = url.searchParams.get("resource") || "overview";
    if (resource === "overview") {
      const [cash] = await Order.aggregate([
        { $match: { mode, status: "paid" } },
        {
          $group: {
            _id: null,
            gross: { $sum: "$amount" },
            refunds: { $sum: "$refundedAmount" },
            vat: { $sum: { $ifNull: ["$vat", 0] } },
          },
        },
      ]);
      const [recurring] = await Subscription.aggregate([
        {
          $match: {
            mode,
            renewalState: "enabled",
            cancelAtPeriodEnd: false,
            paidThrough: { $gt: new Date() },
            status: { $ne: "suspended" },
          },
        },
        {
          $group: {
            _id: null,
            mrr: { $sum: { $divide: ["$plan.amount", "$plan.months"] } },
          },
        },
      ]);
      return Response.json({
        role: actor.adminRole,
        mode,
        metrics: {
          users: await User.countDocuments(),
          qrCodes: await QRCode.countDocuments(),
          paidSubscriptions: await Subscription.countDocuments({
            mode,
            paidThrough: { $gt: new Date() },
            status: { $ne: "suspended" },
          }),
          gross: cash?.gross || 0,
          refunds: cash?.refunds || 0,
          vat: cash?.vat || 0,
          mrr: Math.round(recurring?.mrr || 0),
          failedEvents: await WebhookEvent.countDocuments({
            mode,
            status: "failed",
          }),
          pendingWithdrawals: await Withdrawal.countDocuments({
            mode,
            state: "requested",
          }),
        },
        settings: await settings(),
        plans: await plans(),
        siteContent: await getSiteContent(),
      });
    }
    const Model = resources[resource];
    if (!Model) throw new BillingError("Unknown resource.");
    if (
      actor.adminRole === "analyst" ||
      (actor.adminRole === "support" &&
        !["users", "workspaces", "subscriptions"].includes(resource))
    )
      throw new BillingError("This role cannot access these records.", 403);
    const filter = ["users", "workspaces", "audit"].includes(resource)
      ? {}
      : { mode };
    const query = (url.searchParams.get("q") || "").slice(0, 100);
    if (query) {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (mongoose.isValidObjectId(query)) filter._id = query;
      else if (resource === "users")
        filter.$or = [
          { email: { $regex: escaped, $options: "i" } },
          { name: { $regex: escaped, $options: "i" } },
        ];
      else if (resource === "workspaces")
        filter.name = { $regex: escaped, $options: "i" };
      else if (resource === "orders" || resource === "withdrawals")
        filter.reference = query;
      else if (resource === "invoices")
        filter.$or = [
          { number: { $regex: escaped, $options: "i" } },
          { customerName: { $regex: escaped, $options: "i" } },
          { customerEmail: { $regex: escaped, $options: "i" } },
          { description: { $regex: escaped, $options: "i" } },
        ];
      else throw new BillingError("Search this view by record ID.");
    }
    const page = Math.max(
      1,
      Math.min(10000, Number(url.searchParams.get("page")) || 1),
    );
    const records = await Model.find(filter)
      .select(
        "-password -refreshToken -authorizationCode -providerToken -recipientCode -payload -checkoutUrl",
      )
      .sort({ createdAt: -1 })
      .skip((page - 1) * 25)
      .limit(25)
      .lean();

    // Attach subscriber details so the admin UI can show names instead of IDs.
    if (resource === "subscriptions") {
      const workspaces = await Workspace.find({
        _id: { $in: records.map((r) => r.workspaceId).filter(Boolean) },
      })
        .select("name ownerId")
        .lean();
      const owners = await User.find({
        _id: { $in: workspaces.map((w) => w.ownerId).filter(Boolean) },
      })
        .select("name email")
        .lean();

      const workspaceById = new Map(workspaces.map((w) => [String(w._id), w]));
      const ownerById = new Map(owners.map((u) => [String(u._id), u]));

      for (const record of records) {
        const workspace = workspaceById.get(String(record.workspaceId));
        const owner = workspace && ownerById.get(String(workspace.ownerId));
        record.workspaceName = workspace?.name || "";
        record.subscriberName = owner?.name || "";
        record.subscriberEmail = owner?.email || "";
      }
    }

    // Older invoices only stored workspace/user IDs; fill in the recipient
    // snapshot so the admin UI can show who each invoice belongs to.
    if (resource === "invoices") {
      const legacy = records.filter(
        (r) => (!r.customerEmail || !r.customerName) && (r.workspaceId || r.userId),
      );
      if (legacy.length) {
        const workspaces = await Workspace.find({
          _id: { $in: legacy.map((r) => r.workspaceId).filter(Boolean) },
        })
          .select("name ownerId billingAddress")
          .lean();
        const userIds = new Set(
          legacy.map((r) => r.userId && String(r.userId)).filter(Boolean),
        );
        for (const workspace of workspaces)
          if (workspace.ownerId) userIds.add(String(workspace.ownerId));
        const users = await User.find({ _id: { $in: [...userIds] } })
          .select("name email")
          .lean();
        const workspaceById = new Map(
          workspaces.map((w) => [String(w._id), w]),
        );
        const userById = new Map(users.map((u) => [String(u._id), u]));
        for (const record of legacy) {
          const workspace = record.workspaceId
            ? workspaceById.get(String(record.workspaceId))
            : null;
          const user =
            userById.get(String(record.userId)) ||
            (workspace ? userById.get(String(workspace.ownerId)) : null);
          record.customerName =
            record.customerName ||
            workspace?.name ||
            user?.name ||
            user?.email ||
            "Customer";
          record.customerContact =
            record.customerContact || user?.name || "";
          record.customerEmail = record.customerEmail || user?.email || "";
          record.billingAddress =
            record.billingAddress || workspace?.billingAddress || "";
        }
      }
    }

    return Response.json({
      records,
      page,
      total: await Model.countDocuments(filter),
    });
  } catch (error) {
    return billingError(error);
  }
}
export async function POST(request) {
  try {
    sameOrigin(request);
    const actor = await requireAdmin(["superadmin", "finance", "support"]);
    if (!(await allowAttempt(`admin:${actor._id}`, 20)))
      throw new BillingError("Please wait before trying again.", 429);
    const body = await request.json();
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500)
      throw new BillingError("Provide a reason of 5–500 characters.");
    const superOnly = [
      "settings",
      "plan",
      "role",
      "suspend",
      "complimentary",
      "referral-toggle",
      "site-content",
    ];
    if (superOnly.includes(body.action) && actor.adminRole !== "superadmin")
      throw new BillingError("Superadmin access required.", 403);
    if (actor.adminRole === "support")
      throw new BillingError(
        "Support access is read-only for billing operations.",
        403,
      );
    if (
      !(await bcrypt.compare(
        typeof body.password === "string" ? body.password : "",
        actor.password,
      ))
    )
      throw new BillingError("Confirm your administrator password.", 403);
    const mode = billingMode();
    const audit = (action, resource, before, after) =>
      AuditLog.create({
        actorId: actor._id,
        action,
        resource: String(resource),
        reason,
        before,
        after,
      });
    if (body.action === "settings") {
      const value = body.referral;
      for (const [key, max] of [
        ["discountBps", 5000],
        ["commissionBps", 5000],
        ["holdDays", 365],
        ["attributionDays", 365],
      ])
        if (
          !Number.isInteger(value?.[key]) ||
          value[key] < 0 ||
          value[key] > max
        )
          throw new BillingError(`Invalid ${key}.`);
      if (
        value.minimumWithdrawal !== null &&
        (!Number.isSafeInteger(value.minimumWithdrawal) ||
          value.minimumWithdrawal < 1)
      )
        throw new BillingError(
          "Set a positive withdrawal minimum in kobo, or leave it unset.",
        );
      if (
        !Number.isInteger(body.vatBps) ||
        body.vatBps < 0 ||
        body.vatBps > 5000
      )
        throw new BillingError("Set a VAT rate between 0% and 50%.");
      if (
        typeof value.renewalCommissions !== "boolean" ||
        typeof body.maintenance !== "boolean" ||
        typeof body.trialEnabled !== "boolean"
      )
        throw new BillingError("Invalid settings.");
      const before = await settings();
      const referral = Object.fromEntries(
        [
          "discountBps",
          "commissionBps",
          "holdDays",
          "attributionDays",
          "minimumWithdrawal",
          "renewalCommissions",
        ].map((key) => [key, value[key]]),
      );
      await transaction(async (session) => {
        await BillingSettings.findOneAndUpdate(
          { _id: "global" },
          {
            referral,
            maintenance: body.maintenance,
            vatBps: body.vatBps,
            trialEnabled: body.trialEnabled,
          },
          { upsert: true, session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: "settings.update",
              resource: "global",
              reason,
              before,
              after: {
                referral,
                maintenance: body.maintenance,
                vatBps: body.vatBps,
                trialEnabled: body.trialEnabled,
              },
            },
          ],
          { session },
        );
      });
    } else if (body.action === "site-content") {
      let content;
      try {
        content = normalizeSiteContent(body.content);
      } catch (error) {
        throw new BillingError(error.message);
      }
      const before = await getSiteContent();
      await transaction(async (session) => {
        await SiteContent.findOneAndUpdate(
          { _id: "global" },
          { content },
          { upsert: true, session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: "site.content.update",
              resource: "global",
              reason,
              before,
              after: content,
            },
          ],
          { session },
        );
      });
    } else if (body.action === "plan") {
      const base = PLANS.find((p) => p.key === body.key);
      const date = new Date(body.effectiveAt);
      if (
        !base ||
        !Number.isSafeInteger(body.amount) ||
        body.amount < 100 ||
        body.amount > 100000000 ||
        !Number.isFinite(date.getTime())
      )
        throw new BillingError("Invalid plan configuration.");
      for (const field of ["testPlanCode", "livePlanCode"])
        if (body[field] && !/^PLN_[a-z0-9]+$/i.test(body[field]))
          throw new BillingError("Invalid provider plan code.");
      const latest = await PlanVersion.findOne({ key: base.key }).sort({
        version: -1,
      });
      const version = (latest?.version || 1) + 1;
      await transaction(async (session) => {
        const [created] = await PlanVersion.create(
          [
            {
              ...base,
              version,
              amount: body.amount,
              effectiveAt: date,
              testPlanCode: body.testPlanCode || "",
              livePlanCode: body.livePlanCode || "",
            },
          ],
          { session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: "plan.publish",
              resource: String(created._id),
              reason,
              after: created.toObject(),
            },
          ],
          { session },
        );
      });
    } else if (["role", "suspend"].includes(body.action)) {
      if (!mongoose.isValidObjectId(body.id) || String(actor._id) === body.id)
        throw new BillingError("Use a different valid account.");
      const target = await User.findById(body.id);
      if (!target) throw new BillingError("Account not found.", 404);
      const field = body.action === "role" ? "adminRole" : "suspended";
      if (
        field === "adminRole" &&
        !["none", "superadmin", "finance", "support", "analyst"].includes(
          body.value,
        )
      )
        throw new BillingError("Invalid role.");
      if (field === "suspended" && typeof body.value !== "boolean")
        throw new BillingError("Invalid status.");
      await transaction(async (session) => {
        await User.updateOne(
          { _id: target._id },
          { [field]: body.value },
          { session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: `user.${body.action}`,
              resource: String(target._id),
              reason,
              before: { [field]: target[field] },
              after: { [field]: body.value },
            },
          ],
          { session },
        );
      });
    } else if (body.action === "complimentary") {
      const end = new Date(body.until);
      if (
        !mongoose.isValidObjectId(body.id) ||
        !Number.isFinite(end.getTime()) ||
        end <= new Date() ||
        end.getTime() > Date.now() + 366 * 86400000 ||
        !(await Workspace.exists({ _id: body.id }))
      )
        throw new BillingError(
          "Select a workspace and an expiry within one year.",
        );
      await transaction(async (session) => {
        await Subscription.findOneAndUpdate(
          { workspaceId: body.id, mode },
          { complimentaryThrough: end },
          { upsert: true, session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: "subscription.complimentary",
              resource: body.id,
              reason,
              after: { until: end },
            },
          ],
          { session },
        );
      });
    } else if (body.action === "invoice") {
      const hasWorkspace = Boolean(body.id);
      let workspace = null,
        recipient = null,
        customerName,
        customerContact,
        customerEmail,
        billingAddress;
      if (hasWorkspace) {
        if (!mongoose.isValidObjectId(body.id))
          throw new BillingError("Select a valid subscriber.");
        workspace = await Workspace.findById(body.id).lean();
        if (!workspace)
          throw new BillingError("Subscriber workspace not found.", 404);
        recipient = await User.findById(workspace.ownerId)
          .select("name email")
          .lean();
        if (!recipient?.email)
          throw new BillingError("Subscriber email not found.", 404);
        customerName = workspace.name || recipient.name || recipient.email;
        customerContact = recipient.name || "";
        customerEmail = recipient.email;
        billingAddress = workspace.billingAddress || "";
      } else {
        customerName =
          typeof body.customerName === "string" ? body.customerName.trim() : "";
        customerContact =
          typeof body.customerContact === "string"
            ? body.customerContact.trim()
            : "";
        customerEmail =
          typeof body.customerEmail === "string"
            ? body.customerEmail.trim()
            : "";
        billingAddress =
          typeof body.billingAddress === "string"
            ? body.billingAddress.trim()
            : "";
        if (customerName.length < 2 || customerName.length > 160)
          throw new BillingError(
            "Enter the customer or company name (2–160 characters).",
          );
        if (
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail) ||
          customerEmail.length > 254
        )
          throw new BillingError("Enter a valid customer email address.");
        if (customerContact.length > 120)
          throw new BillingError("Contact name is too long.");
        if (billingAddress.length > 1000)
          throw new BillingError("Billing address is too long.");
      }
      if (
        typeof body.description !== "string" ||
        !body.description.trim() ||
        body.description.trim().length > 300 ||
        !Number.isSafeInteger(body.amount) ||
        body.amount < 100 ||
        body.amount > 100000000
      )
        throw new BillingError(
          "Enter a description and an amount from ₦1 to ₦1,000,000.",
        );
      const dueAt = new Date(body.dueAt);
      if (!Number.isFinite(dueAt.getTime()))
        throw new BillingError("Choose a valid invoice due date.");
      let subtotal = body.amount,
        vat = 0,
        vatBps = 0;
      if (
        body.vatBps !== undefined ||
        body.vat !== undefined ||
        body.subtotal !== undefined
      ) {
        if (
          !Number.isInteger(body.vatBps) ||
          body.vatBps < 0 ||
          body.vatBps > 5000 ||
          !Number.isSafeInteger(body.subtotal) ||
          body.subtotal < 0 ||
          !Number.isSafeInteger(body.vat) ||
          body.vat < 0 ||
          body.subtotal + body.vat !== body.amount
        )
          throw new BillingError("Invalid invoice VAT breakdown.");
        subtotal = body.subtotal;
        vat = body.vat;
        vatBps = body.vatBps;
      }
      const { token, tokenHash } = newInvoiceToken();
      const number = `INV-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const invoice = await Invoice.create({
        workspaceId: workspace?._id,
        userId: recipient?._id,
        mode,
        number,
        tokenHash,
        customerName,
        customerContact,
        customerEmail,
        billingAddress,
        description: body.description.trim(),
        amount: body.amount,
        subtotal,
        vat,
        vatBps,
        dueAt,
        issuedBy: actor._id,
      });
      let invoiceUrl;
      try {
        invoiceUrl = await sendInvoiceEmail(invoice, token);
      } catch (error) {
        await Invoice.deleteOne({ _id: invoice._id });
        throw error;
      }
      await audit("invoice.issue", invoice._id, null, {
        workspaceId: workspace ? String(workspace._id) : undefined,
        customerName,
        customerEmail,
        number,
        amount: body.amount,
        vat,
        dueAt,
        emailSent: true,
      });
      return Response.json({
        success: true,
        id: invoice._id,
        number,
        emailSent: true,
        url: invoiceUrl,
      });
    } else if (
      ["invoice-resend", "invoice-link", "invoice-status"].includes(
        body.action,
      )
    ) {
      if (!mongoose.isValidObjectId(body.id))
        throw new BillingError("Invoice not found.");
      const invoice = await Invoice.findOne({
        _id: body.id,
        mode,
      }).select("+tokenHash");
      if (!invoice) throw new BillingError("Invoice not found.", 404);
      if (body.action === "invoice-status") {
        if (!["issued", "paid", "void"].includes(body.value))
          throw new BillingError("Invalid invoice status.");
        if (invoice.status === body.value)
          throw new BillingError("Invoice already has that status.");
        const before = invoice.status;
        invoice.status = body.value;
        await invoice.save();
        await audit(
          "invoice.status",
          invoice._id,
          { status: before },
          { status: body.value },
        );
        return Response.json({ success: true, status: body.value });
      }
      if (invoice.status === "void")
        throw new BillingError("Void invoices cannot be sent.");
      // Invoices issued before customer snapshots existed only carry IDs.
      if (!invoice.customerEmail) {
        const workspace = invoice.workspaceId
          ? await Workspace.findById(invoice.workspaceId).lean()
          : null;
        const user = invoice.userId
          ? await User.findById(invoice.userId).select("name email").lean()
          : workspace?.ownerId
            ? await User.findById(workspace.ownerId)
                .select("name email")
                .lean()
            : null;
        invoice.customerName =
          invoice.customerName ||
          workspace?.name ||
          user?.name ||
          user?.email ||
          "Customer";
        invoice.customerContact =
          invoice.customerContact || user?.name || "";
        invoice.customerEmail = invoice.customerEmail || user?.email || "";
        invoice.billingAddress =
          invoice.billingAddress || workspace?.billingAddress || "";
      }
      if (!invoice.customerEmail)
        throw new BillingError("Invoice recipient email not found.", 404);
      const { token, tokenHash } = newInvoiceToken();
      const previousHash = invoice.tokenHash;
      invoice.tokenHash = tokenHash;
      if (body.action === "invoice-link") {
        await invoice.save();
        await audit("invoice.link", invoice._id, null, {
          number: invoice.number,
        });
        return Response.json({
          success: true,
          number: invoice.number,
          url: invoiceUrlFor(token),
        });
      }
      invoice.emailStatus = "sent";
      await invoice.save();
      try {
        await sendInvoiceEmail(invoice, token);
      } catch (error) {
        invoice.tokenHash = previousHash;
        invoice.emailStatus = "failed";
        await invoice.save();
        throw error;
      }
      await audit("invoice.resend", invoice._id, null, {
        number: invoice.number,
        customerEmail: invoice.customerEmail,
        emailSent: true,
      });
      return Response.json({
        success: true,
        number: invoice.number,
        emailSent: true,
        url: invoiceUrlFor(token),
      });
    } else if (body.action === "referral-toggle") {
      if (!mongoose.isValidObjectId(body.id) || typeof body.value !== "boolean")
        throw new BillingError("Invalid workspace.");
      await transaction(async (session) => {
        await Workspace.updateOne(
          { _id: body.id },
          { referralEnabled: body.value },
          { session },
        );
        await AuditLog.create(
          [
            {
              actorId: actor._id,
              action: "referral.toggle",
              resource: body.id,
              reason,
              after: { enabled: body.value },
            },
          ],
          { session },
        );
      });
    } else if (body.action === "verify") {
      await audit("payment.verify.request", body.reference);
      await fulfill(body.reference, mode);
    } else if (body.action === "event") {
      const event =
        mongoose.isValidObjectId(body.id) &&
        (await WebhookEvent.findOne({ _id: body.id, mode }));
      if (!event) throw new BillingError("Event not found.");
      await audit("event.retry", event._id);
      await processEvent(event._id);
    } else if (body.action === "cancel") {
      await audit("subscription.cancel.request", body.id);
      await cancelRenewal(body.id, mode);
    } else if (body.action === "reconcile-subscription") {
      const row = await Subscription.findOne({
        workspaceId: body.id,
        mode,
      }).select("+providerToken");
      if (!row || !/^SUB_[a-z0-9]+$/i.test(body.providerCode || ""))
        throw new BillingError(
          "A workspace and provider subscription code are required.",
        );
      const remote = await paystack(
        `/subscription/${body.providerCode}`,
        undefined,
        mode,
      );
      if (
        remote.customer?.customer_code !== row.providerCustomer ||
        remote.plan?.plan_code !== row.plan?.providerPlan
      )
        throw new BillingError(
          "Provider subscription does not match this workspace.",
        );
      await audit(
        "subscription.reconcile",
        row._id,
        { renewalState: row.renewalState },
        { providerCode: body.providerCode },
      );
      await Subscription.updateOne(
        { _id: row._id },
        {
          providerCode: body.providerCode,
          providerToken: remote.email_token,
          renewalState: ["cancelled", "completed", "non-renewing"].includes(
            remote.status,
          )
            ? "cancelled"
            : "enabled",
          cancelAtPeriodEnd: [
            "cancelled",
            "completed",
            "non-renewing",
          ].includes(remote.status),
        },
      );
    } else if (
      [
        "approve-withdrawal",
        "reject-withdrawal",
        "reconcile-withdrawal",
      ].includes(body.action)
    ) {
      const row =
        mongoose.isValidObjectId(body.id) &&
        (await Withdrawal.findOne({ _id: body.id, mode }));
      if (!row) throw new BillingError("Withdrawal not found.");
      if (body.action === "approve-withdrawal")
        await approveWithdrawal(row._id, actor, reason);
      if (body.action === "reject-withdrawal")
        await rejectWithdrawal(row._id, actor, reason);
      if (body.action === "reconcile-withdrawal") {
        await audit("withdrawal.reconcile", row._id);
        await reconcileWithdrawal(row);
      }
    } else throw new BillingError("Unknown administrator action.");
    return Response.json({ success: true });
  } catch (error) {
    return billingError(error);
  }
}
