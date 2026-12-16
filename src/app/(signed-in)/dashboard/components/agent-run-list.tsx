import Link from "next/link";
import {
  Clock,
  Loader2,
  AlertCircle,
  CheckCircle,
  ChevronRight,
  CircleStop,
} from "lucide-react";
import type { AgentRunStatus } from "@prisma/client";

import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { AgentRun } from "@/lib/actions";
import { isStopped } from "@/lib/agent-runs/stop";

const statusConfig: Record<
  AgentRunStatus,
  { label: string; icon: typeof Clock; textColor: string }
> = {
  QUEUED: { label: "Queued", icon: Clock, textColor: "text-blue-500" },
  RUNNING: { label: "Running", icon: Loader2, textColor: "text-yellow-500" },
  FAILED: { label: "Failed", icon: AlertCircle, textColor: "text-red-500" },
  COMPLETED: {
    label: "Completed",
    icon: CheckCircle,
    textColor: "text-green-500",
  },
};

/** A run stopped from the app is FAILED underneath; say what happened. */
const stoppedConfig = {
  label: "Stopped",
  icon: CircleStop,
  textColor: "text-neutral-500",
};

export function AgentRunList({ agentRuns }: { agentRuns: AgentRun[] }) {
  if (agentRuns.length === 0) {
    return null;
  }

  return (
    <Card className="mb-6">
      <CardHeader className="px-4 pb-3">
        <h3 className="font-semibold">Agent Runs</h3>
        <p className="text-sm text-muted-foreground">
          Tasks you&apos;ve given the AI agent
        </p>
      </CardHeader>
      <CardContent className="px-4 pt-0">
        <div className="flex flex-col gap-2">
          {agentRuns.map((agentRun) => {
            const config = isStopped(agentRun)
              ? stoppedConfig
              : statusConfig[agentRun.status];
            const Icon = config.icon;
            const label = agentRun.app?.metadata.name ?? agentRun.targetInput;
            return (
              <Link
                key={agentRun.id}
                href={`/agent-runs/${agentRun.id}`}
                className="group flex cursor-pointer items-center justify-between gap-3 rounded-md border border-neutral-200 px-3 py-2.5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
              >
                <div className="min-w-0 flex-1">
                  <div className="group-hover:text-primary truncate text-sm font-medium transition-colors">
                    {label}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {agentRun.description}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge
                    variant="secondary"
                    className={cn(
                      config.textColor,
                      "flex items-center gap-1 font-normal",
                    )}
                  >
                    <Icon className="size-3" />
                    {config.label}
                  </Badge>
                  <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                </div>
              </Link>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
