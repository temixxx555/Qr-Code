import test from "node:test";
import assert from "node:assert/strict";
import { runDailyBillingJobs } from "../scripts/run-daily-billing.mjs";

test("Hostinger runner calls both protected billing routes with its bearer secret", async () => {
  const requests = [];
  const body = await runDailyBillingJobs({
    baseUrl: "https://example.test/",
    cronSecret: "a-secret-with-at-least-32-characters",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response('{"ok":true}', {
        status: 200,
      });
    },
  });

  assert.equal(
    body,
    '{"/api/billing/reconcile":"{\\"ok\\":true}","/api/billing/reminders":"{\\"ok\\":true}"}',
  );
  assert.deepEqual(
    requests.map(({ url }) => url),
    [
      "https://example.test/api/billing/reconcile",
      "https://example.test/api/billing/reminders",
    ],
  );
  assert.equal(requests[0].options.method, "POST");
  assert.equal(
    requests[0].options.headers.Authorization,
    "Bearer a-secret-with-at-least-32-characters",
  );
});

test("Hostinger runner reports endpoint errors", async () => {
  await assert.rejects(
    runDailyBillingJobs({
      baseUrl: "https://example.test",
      cronSecret: "a-secret-with-at-least-32-characters",
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
    }),
    /\/api\/billing\/reconcile failed \(401\): Unauthorized/,
  );
});

test("Hostinger runner requires its app URL and cron secret", async () => {
  await assert.rejects(
    runDailyBillingJobs({ baseUrl: "", cronSecret: "" }),
    /NEXT_PUBLIC_APP_URL.*CRON_SECRET/,
  );
});
