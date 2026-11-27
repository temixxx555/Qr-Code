import "server-only";
import { domainToASCII } from "node:url";

export function normalizeCustomDomain(value) {
  if (typeof value !== "string") return null;
  const input = value.trim().toLowerCase().replace(/\.$/, "");
  if (!input || input.includes("://") || /[\s/:?#@]/.test(input)) return null;
  const domain = domainToASCII(input);
  if (
    !domain ||
    domain.length > 253 ||
    !domain.includes(".") ||
    domain === "localhost" ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(domain) ||
    domain.split(".").some((label) =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    )
  )
    return null;
  return domain;
}

export function domainVerificationName(domain) {
  return `_smartqr-verification.${domain}`;
}

export function domainVerificationHost(domain) {
  const labels = domain.split(".");
  if (labels.length < 3)
    return { host: "_smartqr-verification", zone: domain };
  return {
    host: `_smartqr-verification.${labels.slice(0, -2).join(".")}`,
    zone: labels.slice(-2).join("."),
  };
}

export function customDomainOrigin(domain, verifiedAt) {
  return domain && verifiedAt ? `https://${domain}` : "";
}
