import { pathToFileURL } from "node:url";

const ROUTES = ["/api/billing/reconcile", "/api/billing/reminders"];

export async function runDailyBillingJobs({
  baseUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.QR_PUBLIC_ORIGIN,
  cronSecret = process.env.CRON_SECRET,
  fetchImpl = fetch,
} = {}) {
  if (!baseUrl || !cronSecret) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL (or QR_PUBLIC_ORIGIN) and CRON_SECRET are required.",
    );
  }

  const results = {};
  for (const route of ROUTES) {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Daily billing request to ${route} failed (${response.status}): ${body}`);
    }
    results[route] = body;
  }
  const result = JSON.stringify(results);
  console.log(result);
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runDailyBillingJobs().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

