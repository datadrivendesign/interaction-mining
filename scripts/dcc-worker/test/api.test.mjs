import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WorkerApiError,
  checkBaseUrl,
  createWorkerApi,
  isRetryable,
} from "../api.mjs";

const TOKEN = "t".repeat(40);

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    const { status, body } = next;
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  };
  return { fn, calls };
}

test("checkBaseUrl: https anywhere, http only on localhost", () => {
  assert.equal(
    checkBaseUrl("https://lab.example.org/x"),
    "https://lab.example.org",
  );
  assert.equal(checkBaseUrl("http://localhost:3000"), "http://localhost:3000");
  assert.throws(() => checkBaseUrl("http://lab.example.org"), /must use https/);
  assert.throws(() => checkBaseUrl("not a url"), /not a URL/);
});

test("claim posts the token and returns the job, or null on 204", async () => {
  const job = {
    agentRunId: "a".repeat(24),
    leaseId: "l",
    attempt: 1,
    targetInput: "https://e.com",
    description: "d",
  };
  const { fn, calls } = fakeFetch([
    { status: 200, body: job },
    { status: 204 },
  ]);
  const api = createWorkerApi({
    baseUrl: "https://lab.example.org",
    token: TOKEN,
    fetchFn: fn,
  });
  assert.deepEqual(await api.claim({ ios: true }), job);
  assert.equal(await api.claim({ ios: false }), null);
  assert.equal(
    calls[0].url,
    "https://lab.example.org/api/agent-runs/worker/claim",
  );
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[1].init.body), { ios: false });
});

test("a 409 is an answer (lease lost), not an error", async () => {
  const { fn } = fakeFetch([
    { status: 409, body: { error: "lost" } },
    { status: 409 },
    { status: 409 },
  ]);
  const api = createWorkerApi({
    baseUrl: "https://lab.example.org",
    token: TOKEN,
    fetchFn: fn,
  });
  assert.equal(await api.heartbeat("id", "lease"), false);
  assert.equal(
    await api.complete("id", { leaseId: "lease", outcome: "success" }),
    false,
  );
  assert.equal(
    await api.uploadUrls("id", "lease", [{ step: 0, bytes: 1 }]),
    null,
  );
});

test("other failures throw with their status; only network, 429 and 5xx retry", async () => {
  const { fn } = fakeFetch([
    { status: 401, body: { error: "Unauthorized." } },
    { status: 503 },
    new TypeError("fetch failed"),
  ]);
  const api = createWorkerApi({
    baseUrl: "https://lab.example.org",
    token: TOKEN,
    fetchFn: fn,
  });
  const unauthorized = await api.claim({ ios: true }).catch((e) => e);
  assert.ok(unauthorized instanceof WorkerApiError);
  assert.equal(unauthorized.status, 401);
  assert.equal(isRetryable(unauthorized), false);
  const down = await api.claim({ ios: true }).catch((e) => e);
  assert.equal(isRetryable(down), true);
  const offline = await api.claim({ ios: true }).catch((e) => e);
  assert.equal(offline.status, null);
  assert.equal(isRetryable(offline), true);
});

test("putScreenshot PUTs the PNG to the signed link and never puts the link in errors", async () => {
  const signed =
    "https://bucket.s3.amazonaws.com/agent-runs/x/steps/0.png?X-Amz-Signature=secret";
  const { fn, calls } = fakeFetch([{ status: 200 }, { status: 403 }]);
  const api = createWorkerApi({
    baseUrl: "https://lab.example.org",
    token: TOKEN,
    fetchFn: fn,
  });
  await api.putScreenshot(signed, Buffer.from([1, 2, 3]));
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.headers["Content-Type"], "image/png");
  assert.ok(!("Authorization" in calls[0].init.headers));
  const err = await api.putScreenshot(signed, Buffer.from([1])).catch((e) => e);
  assert.equal(err.status, 403);
  assert.ok(!err.message.includes("Signature"));
});

test("progress sends the steps; 409 is a lost lease, 404 an app without the route", async () => {
  const { fn, calls } = fakeFetch([
    { status: 200, body: { steps: 1 } },
    { status: 409, body: { error: "lost" } },
    { status: 404, body: { error: "Not found." } },
    { status: 400, body: { error: "Invalid steps.0.action." } },
  ]);
  const api = createWorkerApi({
    baseUrl: "https://lab.example.org",
    token: TOKEN,
    fetchFn: fn,
  });
  const steps = [{ step: 0, action: { type: "click" } }];
  assert.equal(await api.progress("a".repeat(24), "L", steps), true);
  assert.equal(
    calls[0].url,
    `https://lab.example.org/api/agent-runs/worker/${"a".repeat(24)}/progress`,
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), { leaseId: "L", steps });
  assert.equal(await api.progress("a".repeat(24), "L", steps), false);
  assert.equal(await api.progress("a".repeat(24), "L", steps), null);
  await assert.rejects(
    api.progress("a".repeat(24), "L", steps),
    (err) => err instanceof WorkerApiError && err.status === 400,
  );
});
