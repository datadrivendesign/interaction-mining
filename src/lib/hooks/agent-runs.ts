import useSWR from "swr";
import { canUseAgentRuns } from "../actions";

/**
 * Whether the signed-in user may use agent runs: a yes/no from the server
 * (the allowlist never reaches the browser). Keyed by email, so another user
 * signing in never sees the last one's answer; cached, so moving between
 * pages does not ask again. False while asking, on failure, when signed out
 * and where the deployment has agent runs off (no request is made then).
 */
export function useAgentRunsAccess(
  email: string | null,
  enabled: boolean,
): boolean {
  const { data } = useSWR(
    enabled && email ? ["agent-runs-access", email] : null,
    () => canUseAgentRuns(),
    { revalidateOnFocus: false },
  );
  return data === true;
}
