import crypto from "node:crypto";
import { connectDB } from "@/app/lib/mongodb";
import { Invoice, Workspace } from "@/app/models/Billing";
import User from "@/app/models/User";
import { money } from "@/lib/billing-rules";

const escape = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      character
    ],
  );

export async function GET(_request, { params }) {
  await connectDB();
  const { token } = await params;
  if (!/^[a-f0-9]{64}$/i.test(token))
    return new Response("Invoice not found.", { status: 404 });
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const invoice = await Invoice.findOne({ tokenHash }).select("+tokenHash").lean();
  if (!invoice) return new Response("Invoice not found.", { status: 404 });
  const [workspace, user] = await Promise.all([
    Workspace.findById(invoice.workspaceId).lean(),
    User.findById(invoice.userId).select("name email").lean(),
  ]);
  const date = (value) =>
    value
      ? new Date(value).toLocaleDateString("en-NG", { dateStyle: "long", timeZone: "Africa/Lagos" })
      : "—";
  const title = `Invoice ${escape(invoice.number)}`;
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px system-ui;max-width:760px;margin:48px auto;padding:24px;color:#18342b}header{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #16a34a;padding-bottom:24px}h1{color:#059669}section{margin-top:32px}.amount{font-size:28px;font-weight:700}.muted{color:#64748b}button{border:0;border-radius:8px;background:#16a34a;color:#fff;padding:12px 18px;font:inherit;cursor:pointer}@media print{button{display:none}body{margin:0 auto}}</style><header><div><h1>Smart QR</h1><p>Subscription invoice</p></div><div><strong>${title}</strong><p class="muted">Issued ${date(invoice.createdAt)}</p><p class="muted">Due ${date(invoice.dueAt)}</p></div></header><section><p class="muted">Bill to</p><strong>${escape(workspace?.name || user?.name || "Subscriber")}</strong><p>${escape(user?.name)}</p><p>${escape(user?.email)}</p>${workspace?.billingAddress ? `<p>${escape(workspace.billingAddress)}</p>` : ""}</section><section><p class="muted">Description</p><p>${escape(invoice.description)}</p><p class="amount">${escape(money(invoice.amount))}</p><p class="muted">Status: ${escape(invoice.status)}</p></section><button onclick="window.print()">Print / Save as PDF</button></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
