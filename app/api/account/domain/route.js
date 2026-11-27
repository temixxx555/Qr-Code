import crypto from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { connectDB } from "@/app/lib/mongodb";
import { getAuthenticatedUser } from "@/app/lib/auth";
import User from "@/app/models/User";
import {
  customDomainOrigin,
  domainVerificationHost,
  domainVerificationName,
  normalizeCustomDomain,
} from "@/app/lib/custom-domain";
import { publicOrigin } from "@/app/lib/qr-service";

function checkSameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const requestHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host");
  try {
    return new URL(origin).host.toLowerCase() === requestHost?.toLowerCase();
  } catch {
    return false;
  }
}

function hostingTarget() {
  const configured =
    process.env.QR_DOMAIN_TARGET ||
    process.env.QR_PUBLIC_ORIGIN ||
    process.env.NEXT_PUBLIC_APP_URL;
  if (!configured?.trim()) return "";

  try {
    const value = configured.trim();
    const url = /^[a-z][a-z\d+.-]*:\/\//i.test(value)
      ? new URL(value)
      : new URL(`https://${value}`);
    return url.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export async function GET() {
  try {
    const auth = await getAuthenticatedUser();
    if (!auth)
      return Response.json(
        { message: "Sign in to continue." },
        { status: 401 },
      );
    const user = await User.findById(auth.userId).select(
      "+customDomainToken customDomain customDomainVerifiedAt",
    );
    if (!user)
      return Response.json({ message: "Account not found." }, { status: 404 });
    const verified = Boolean(user.customDomain && user.customDomainVerifiedAt);
    return Response.json({
      domain: user.customDomain || "",
      verified,
      verificationName: user.customDomain
        ? domainVerificationName(user.customDomain)
        : "",
      verificationHost: user.customDomain
        ? domainVerificationHost(user.customDomain)
        : null,
      verificationToken: user.customDomainToken || "",
      origin: customDomainOrigin(
        user.customDomain,
        user.customDomainVerifiedAt,
      ),
      target: hostingTarget(),
    });
  } catch {
    return Response.json(
      { message: "Could not load domain settings." },
      { status: 500 },
    );
  }
}

export async function POST(request) {
  if (!checkSameOrigin(request))
    return Response.json(
      { message: "Invalid request origin." },
      { status: 403 },
    );
  try {
    const auth = await getAuthenticatedUser();
    if (!auth)
      return Response.json(
        { message: "Sign in to continue." },
        { status: 401 },
      );
    const body = await request.json();
    await connectDB();
    const user = await User.findById(auth.userId).select(
      "+customDomainToken customDomain customDomainVerifiedAt",
    );
    if (!user)
      return Response.json({ message: "Account not found." }, { status: 404 });

    if (body.action === "disconnect") {
      user.customDomain = null;
      user.customDomainToken = null;
      user.customDomainVerifiedAt = null;
      await user.save();
      return Response.json({
        success: true,
        message: "Custom domain disconnected.",
      });
    }

    if (body.action === "connect") {
      const domain = normalizeCustomDomain(body.domain);
      if (!domain)
        return Response.json(
          {
            message:
              "Enter a valid domain or subdomain, without https:// or a path.",
          },
          { status: 400 },
        );
      const appHost = new URL(publicOrigin(request)).hostname.toLowerCase();
      if (domain === appHost || domain.endsWith(`.${appHost}`))
        return Response.json(
          { message: "Use a domain you control outside the SmartQR domain." },
          { status: 400 },
        );
      const claimed = await User.exists({
        _id: { $ne: user._id },
        customDomain: domain,
      });
      if (claimed)
        return Response.json(
          { message: "That domain is already connected to another account." },
          { status: 409 },
        );
      user.customDomain = domain;
      user.customDomainToken = `smartqr-domain-verification=${crypto.randomBytes(24).toString("hex")}`;
      user.customDomainVerifiedAt = null;
      await user.save();
      return Response.json({
        success: true,
        message: "Domain saved. Add the DNS records, then verify ownership.",
      });
    }

    if (body.action === "verify") {
      if (!user.customDomain || !user.customDomainToken)
        return Response.json(
          { message: "Connect a domain first." },
          { status: 400 },
        );
      if (!hostingTarget())
        return Response.json(
          {
            message:
              "SmartQR's custom-domain routing target is not configured yet. Please contact SmartQR support.",
          },
          { status: 503 },
        );
      let records = [];
      try {
        records = await resolveTxt(domainVerificationName(user.customDomain));
      } catch {}
      const found = records.some(
        (record) => record.join("") === user.customDomainToken,
      );
      if (!found)
        return Response.json(
          {
            message:
              "Verification record not found yet. Check the DNS record and try again.",
          },
          { status: 400 },
        );
      user.customDomainVerifiedAt = new Date();
      await user.save();
      return Response.json({
        success: true,
        message: "Domain verified. New QR links will use your domain.",
      });
    }

    return Response.json(
      { message: "Unknown domain action." },
      { status: 400 },
    );
  } catch (error) {
    if (error.code === 11000)
      return Response.json(
        { message: "That domain is already connected to another account." },
        { status: 409 },
      );
    return Response.json(
      { message: error.message || "Could not update domain settings." },
      { status: 400 },
    );
  }
}
