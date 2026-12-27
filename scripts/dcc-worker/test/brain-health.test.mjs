import { test } from "node:test";
import assert from "node:assert/strict";
import { probeBrain } from "../brain-health.mjs";

const reply = (status, body) => async () =>
  new Response(JSON.stringify(body), { status });

test("probeBrain is healthy only when the chat comes back with text", async () => {
  const opts = { url: "http://o", model: "m" };
  assert.deepEqual(
    await probeBrain({
      ...opts,
      fetchFn: reply(200, { message: { content: "OK" } }),
    }),
    { ok: true },
  );
  // What Ollama sent for every call after the 2026-12-19 GPU fault.
  assert.deepEqual(
    await probeBrain({
      ...opts,
      fetchFn: reply(200, { message: { content: "" } }),
    }),
    { ok: false, why: "it answered with no text" },
  );
  assert.deepEqual(
    await probeBrain({
      ...opts,
      fetchFn: reply(404, { error: "model not found" }),
    }),
    { ok: false, why: "HTTP 404" },
  );
  const refused = await probeBrain({
    ...opts,
    fetchFn: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  assert.deepEqual(refused, { ok: false, why: "connect ECONNREFUSED" });
});

test("probeBrain sends a short chat to the run's model, with the key when set", async () => {
  let seen;
  await probeBrain({
    url: "http://o:11435",
    model: "qwen3.8:27b",
    apiKey: "k",
    fetchFn: async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ message: { content: "OK" } }));
    },
  });
  assert.equal(seen.url, "http://o:11435/api/chat");
  assert.equal(seen.init.headers.Authorization, "Bearer k");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, "qwen3.8:27b");
  assert.equal(body.think, false);
  assert.equal(body.options.num_predict, 16);
});
