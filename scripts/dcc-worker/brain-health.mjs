// Checks that the brain's Ollama server answers before the worker starts a
// run. After a GPU fault on d3po (2026-12-19) Ollama answered every call with
// an empty 200 in under 100 ms; the worker kept taking runs, and each one
// failed or claimed a false success. A run only starts once a tiny chat comes
// back with text.

// Well inside the app's 2-minute lease, which isn't heartbeated during the
// probe: a lease that runs out spends one of the run's attempts.
export const PROBE_TIMEOUT_MS = 60_000;
export const FIRST_RETRY_MS = 30_000;
export const MAX_RETRY_MS = 10 * 60_000;

/**
 * One short chat with the run's model. A cold load of a large model takes
 * tens of seconds, hence the long timeout.
 * @param {{url: string, model: string, apiKey?: string, fetchFn?: typeof fetch, timeoutMs?: number}} opts
 * @returns {Promise<{ok: true} | {ok: false, why: string}>}
 */
export async function probeBrain(opts) {
  const fetchFn = opts.fetchFn ?? fetch;
  const headers = { "Content-Type": "application/json" };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  try {
    const res = await fetchFn(`${opts.url}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: opts.model,
        messages: [{ role: "user", content: "Reply with the word OK." }],
        stream: false,
        think: false,
        options: { num_predict: 16 },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, why: `HTTP ${res.status}` };
    const body = await res.json().catch(() => null);
    const text = body?.message?.content;
    if (typeof text !== "string" || text.trim() === "")
      return { ok: false, why: "it answered with no text" };
    return { ok: true };
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : String(err) };
  }
}
