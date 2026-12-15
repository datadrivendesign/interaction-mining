/**
 * The worker's side of the app's worker API (/api/agent-runs/worker/...).
 * Every call is an outbound HTTPS request with the bearer token; the worker
 * opens no port of its own.
 *
 * Errors: a 409 (this worker lost the run) comes back as a value, because
 * the caller acts on it. Anything else that is not 2xx throws a WorkerApiError
 * carrying the status, so callers can retry network trouble and 5xx.
 */

export class WorkerApiError extends Error {
  /**
   * @param {string} message
   * @param {number | null} status HTTP status, or null when no response came.
   */
  constructor(message, status) {
    super(message);
    this.name = "WorkerApiError";
    this.status = status;
  }
}

/** True for failures worth retrying: no response, 429 or a 5xx. */
export function isRetryable(err) {
  if (!(err instanceof WorkerApiError)) return true;
  return err.status === null || err.status === 429 || err.status >= 500;
}

/**
 * The app's address must be https, except a local app on this machine.
 * @param {string} baseUrl
 */
export function checkBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`AGENT_RUNS_URL is not a URL: ${baseUrl}`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("AGENT_RUNS_URL must use https (http only for localhost)");
  }
  return url.origin;
}

/**
 * @param {{
 *   baseUrl: string,
 *   token: string,
 *   fetchFn?: typeof fetch,
 *   timeoutMs?: number,
 * }} opts
 */
export function createWorkerApi(opts) {
  const origin = checkBaseUrl(opts.baseUrl);
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  /** @returns {Promise<{status: number, body: unknown}>} */
  async function post(path, body) {
    let res;
    try {
      res = await fetchFn(`${origin}/api/agent-runs/worker/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${opts.token}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new WorkerApiError(
        `${path}: no response (${err instanceof Error ? err.message : String(err)})`,
        null,
      );
    }
    const text = await res.text().catch(() => "");
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (res.ok || res.status === 409)
      return { status: res.status, body: parsed };
    const reason =
      parsed && typeof parsed.error === "string" ? `: ${parsed.error}` : "";
    throw new WorkerApiError(
      `${path} responded ${res.status}${reason}`,
      res.status,
    );
  }

  return {
    /**
     * @param {{ios: boolean}} worker
     * @returns {Promise<null | {agentRunId: string, leaseId: string, attempt: number, targetInput: string, description: string}>}
     */
    async claim(worker) {
      const { status, body } = await post("claim", { ios: worker.ios });
      return status === 204 ? null : /** @type {any} */ (body);
    },

    /** @returns {Promise<boolean>} false when the lease is lost. */
    async heartbeat(agentRunId, leaseId) {
      const { status } = await post(`${agentRunId}/heartbeat`, { leaseId });
      return status !== 409;
    },

    /** @returns {Promise<boolean>} false when the lease was already lost. */
    async release(agentRunId, leaseId, reason) {
      const { status } = await post(`${agentRunId}/release`, {
        leaseId,
        reason: reason.slice(0, 500),
      });
      return status !== 409;
    },

    /**
     * @param {Array<{step: number, bytes: number}>} screenshots
     * @returns {Promise<null | Array<{step: number, key: string, url: string}>>} null when the lease is lost.
     */
    async uploadUrls(agentRunId, leaseId, screenshots) {
      const { status, body } = await post(`${agentRunId}/upload-urls`, {
        leaseId,
        screenshots,
      });
      return status === 409 ? null : /** @type {any} */ (body).uploads;
    },

    /**
     * The steps finished so far, for the run page.
     * @param {Array<Record<string, unknown>>} steps
     * @returns {Promise<boolean | null>} false when the lease is lost; null
     *   when the app has no progress route (an older app).
     */
    async progress(agentRunId, leaseId, steps) {
      try {
        const { status } = await post(`${agentRunId}/progress`, {
          leaseId,
          steps,
        });
        return status !== 409;
      } catch (err) {
        if (err instanceof WorkerApiError && err.status === 404) return null;
        throw err;
      }
    },

    /** @returns {Promise<boolean>} false when the lease is lost. */
    async complete(agentRunId, body) {
      const { status } = await post(`${agentRunId}/complete`, body);
      return status !== 409;
    },

    /**
     * PUTs one screenshot to its presigned link. Content-Type and length are
     * part of the signature, so they must match what was declared.
     * @param {string} url
     * @param {Buffer} bytes
     */
    async putScreenshot(url, bytes) {
      let res;
      try {
        res = await fetchFn(url, {
          method: "PUT",
          headers: { "Content-Type": "image/png" },
          body: bytes,
          signal: AbortSignal.timeout(timeoutMs * 2),
        });
      } catch (err) {
        throw new WorkerApiError(
          `screenshot upload: no response (${err instanceof Error ? err.message : String(err)})`,
          null,
        );
      }
      if (!res.ok) {
        throw new WorkerApiError(
          `screenshot upload responded ${res.status}`,
          res.status,
        );
      }
    },
  };
}
