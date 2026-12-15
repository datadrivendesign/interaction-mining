/**
 * Who may use Capture Trace. It is a lab-only prototype: a deployment turns it
 * on with NEXT_PUBLIC_CAPTURE_TRACE=true, and then admins plus the Google
 * addresses in CAPTURE_TRACE_ALLOWED_EMAILS (comma-separated) get in. A
 * deployment that never sets the flag (main, prod) keeps it closed to everyone.
 *
 * Plain functions with no imports, so they run in the browser (the nav bar
 * reads the flag) and under `node --test`. The session check that combines
 * them with the admin role is `isLabMember` in roles.ts.
 */

/** True when this deployment has Capture Trace turned on. */
export function captureTraceEnabled(flag: string | undefined): boolean {
  return flag?.trim().toLowerCase() === "true";
}

/** The allowlist as lowercased addresses; empty for an unset or blank value. */
export function parseAllowedEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

/** True when `email` is on the comma-separated allowlist `raw`. */
export function emailIsAllowed(
  email: string | null | undefined,
  raw: string | undefined,
): boolean {
  const normalized = email?.trim().toLowerCase();
  return !!normalized && parseAllowedEmails(raw).has(normalized);
}
