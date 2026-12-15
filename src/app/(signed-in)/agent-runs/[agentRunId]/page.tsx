import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getAgentRunTrace } from "@/lib/actions/agent-run";
import { NotAuthorized } from "@/components/authorized";
import { AgentRunViewer } from "./components/agent-run-viewer";

export default async function Page({
  params,
}: {
  params: Promise<{ agentRunId: string }>;
}) {
  const { agentRunId } = await params;

  const session = await auth();
  if (!session?.user) {
    redirect(`/sign-in?callbackUrl=/agent-runs/${agentRunId}`);
  }

  const result = await getAgentRunTrace(agentRunId);

  if (!result.ok || !result.data) {
    if (result.message === "Unauthorized.") {
      return <NotAuthorized />;
    }
    notFound();
  }

  const { agentRun, trace } = result.data;

  return <AgentRunViewer agentRun={agentRun} trace={trace} />;
}
