import "server-only";
import crypto from "node:crypto";
import { Resend } from "resend";
import { BillingError } from "./access";
import { money, vatLabel } from "@/lib/billing-rules";

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      character
    ],
  );

export function newInvoiceToken() {
  const token = crypto.randomBytes(32).toString("hex");
  return {
    token,
    tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
  };
}

export function invoiceOrigin() {
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.QR_PUBLIC_ORIGIN ||
    ""
  )
    .trim()
    .replace(/\/$/, "");
  if (!appUrl) throw new BillingError("Invoice email configuration is incomplete.", 503);
  return appUrl;
}

export function invoiceUrlFor(token) {
  return `${invoiceOrigin()}/api/billing/invoice/${token}`;
}

export async function sendInvoiceEmail(invoice, token) {
  const appUrl = invoiceOrigin();
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM?.trim();
  if (!resendKey || !from)
    throw new BillingError("Invoice email configuration is incomplete.", 503);
  const recipientEmail = invoice.customerEmail;
  if (!recipientEmail)
    throw new BillingError("Invoice recipient email not found.", 404);
  const invoiceUrl = `${appUrl}/api/billing/invoice/${token}`;
  const greeting =
    invoice.customerContact || invoice.customerName || "there";
  const due = invoice.dueAt
    ? new Date(invoice.dueAt).toLocaleDateString("en-NG", {
        dateStyle: "long",
        timeZone: "Africa/Lagos",
      })
    : "—";
  const vat = Number(invoice.vat) || 0;
  const subtotal = Number.isSafeInteger(invoice.subtotal)
    ? invoice.subtotal
    : invoice.amount - vat;
  const breakdownText =
    vat > 0
      ? `Subtotal: ${money(subtotal)}. ${vatLabel(invoice.vatBps)}: ${money(vat)}. Total: ${money(invoice.amount)}.`
      : `Amount: ${money(invoice.amount)}.`;
  const breakdownHtml =
    vat > 0
      ? `Subtotal: ${escapeHtml(money(subtotal))}<br>${escapeHtml(vatLabel(invoice.vatBps))}: ${escapeHtml(money(vat))}<br>`
      : "";
  try {
    const { error } = await new Resend(resendKey).emails.send({
      from,
      to: [recipientEmail],
      subject: `Invoice ${invoice.number} from Smart QR`,
      text: `Hi ${greeting},\n\nYour invoice ${invoice.number} for ${invoice.description} is ready. ${breakdownText} Due: ${due}.\n\nView and print your invoice: ${invoiceUrl}`,
      html: `<p>Hi ${escapeHtml(greeting)},</p><p>Your invoice <strong>${escapeHtml(invoice.number)}</strong> is ready.</p><p>${escapeHtml(invoice.description)}</p><p>${breakdownHtml}Total: <strong>${escapeHtml(money(invoice.amount))}</strong><br>Due: ${escapeHtml(due)}</p><p><a href="${invoiceUrl}">View and print invoice</a></p>`,
    });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.error("Invoice email failed:", error?.message || error);
    throw new BillingError(
      "The invoice email could not be sent. Try again later.",
      503,
    );
  }
  return invoiceUrl;
}
