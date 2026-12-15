import { createServer } from "node:http";
import { classifyTarget, isPrivateOrLoopbackHost } from "./target.mjs";

// Kept as an export here for callers that imported it from server.mjs; the
// check itself now lives with the target classifier.
export { isPrivateOrLoopbackHost };

/**
 * Why a targetInput cannot be dispatched, or null when it can. Websites are
 * always accepted; iOS targets (a bundle id or an App Store link) only when
 * this worker has a phone configured. Play Store listings and private hosts
 * are never accepted.
 * @param {string} targetInput
 * @param {boolean} iosEnabled
 * @returns {string | null}
 */
/**
 * Why a dispatch's callbackUrl cannot be used, or null when it can.
 * @param {unknown} callbackUrl
 * @returns {string | null}
 */
export function callbackUrlProblem(callbackUrl) {
  if (typeof callbackUrl !== "string") return "callbackUrl must be a string";
  let url;
  try {
    url = new URL(callbackUrl);
  } catch {
    return "callbackUrl is not a valid URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "callbackUrl must be http or https";
  }
  if (!isPrivateOrLoopbackHost(url.hostname)) {
    return "callbackUrl must point at a loopback or private address";
  }
  return null;
}

export function dispatchProblem(targetInput, iosEnabled) {
  const target = classifyTarget(targetInput);
  if (target === null) return "Invalid dispatch payload";
  if (target.kind === "ios" && !iosEnabled) {
    return "iOS targets are not enabled on this worker";
  }
  return null;
}

/**
 * @param {{
 *   authToken: string,
 *   enqueue: (job: {crawlRequestId: string, targetInput: string, description: string}) => void,
 *   iosEnabled?: boolean,
 * }} deps
 * @returns {import("node:http").Server}
 */
export function createDccWorkerServer(deps) {
  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "POST" && req.url === "/dispatch") {
      const authHeader = req.headers["authorization"];
      if (authHeader !== `Bearer ${deps.authToken}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      let body = "";
      for await (const chunk of req) body += chunk;

      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON" }));
        return;
      }

      const { crawlRequestId, targetInput, description, callbackUrl } =
        payload ?? {};
      const isShaped =
        typeof crawlRequestId === "string" &&
        crawlRequestId.length > 0 &&
        typeof targetInput === "string" &&
        typeof description === "string" &&
        description.length > 0;
      const problem = isShaped
        ? dispatchProblem(targetInput, deps.iosEnabled === true)
        : "Invalid dispatch payload";

      if (problem !== null) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: problem }));
        return;
      }
      // The dispatching app may say where to post the result, so two app
      // instances (a labmate's shared copy on this machine, a developer's
      // laptop behind a reverse tunnel) can share one worker. Only loopback
      // or private addresses: the worker never calls out to the internet.
      if (
        callbackUrl !== undefined &&
        callbackUrlProblem(callbackUrl) !== null
      ) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: callbackUrlProblem(callbackUrl) }));
        return;
      }

      deps.enqueue({
        crawlRequestId,
        targetInput,
        description,
        ...(typeof callbackUrl === "string" ? { callbackUrl } : {}),
      });
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
}
