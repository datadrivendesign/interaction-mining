"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle,
  ChevronRight,
  CircleStop,
  Clock,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import type { AgentRunStatus } from "@prisma/client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { deleteAgentRun, type AgentRun } from "@/lib/actions/agent-run";
import { isStopped } from "@/lib/agent-runs/stop";
import {
  AGENT_RUN_LIST_LIMIT,
  type AgentRunColumn,
  agentRunColumn,
  isDeletable,
} from "@/lib/agent-runs/list";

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

const columnConfig: Record<
  AgentRunColumn,
  {
    label: string;
    description: string;
    empty: string;
    icon: typeof Clock;
    textColor: string;
  }
> = {
  active: {
    label: "Active",
    description: "Queued or running now",
    empty: "No active runs",
    icon: Clock,
    textColor: "text-blue-500",
  },
  completed: {
    label: "Completed",
    description: "The agent finished the task",
    empty: "No completed runs",
    icon: CheckCircle,
    textColor: "text-green-500",
  },
  failed: {
    label: "Failed / stopped",
    description: "Ended early, failed, or stopped",
    empty: "No failed or stopped runs",
    icon: AlertCircle,
    textColor: "text-red-500",
  },
};

const COLUMNS: AgentRunColumn[] = ["active", "completed", "failed"];

/** Rows a column shows on small screens before "Show all". */
const MOBILE_ROWS = 5;

/** Short local date and time; the browser's zone differs from the server's. */
function formatWhen(date: Date): string {
  return new Date(date).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Deletes one run after a confirmation. The button stays disabled while the
 * request is out, so one press sends one request.
 */
function DeleteRunButton({
  agentRun,
  label,
  onDeleted,
}: {
  agentRun: AgentRun;
  label: string;
  onDeleted: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      const result = await deleteAgentRun(agentRun.id);
      if (result.ok) {
        setOpen(false);
        onDeleted(agentRun.id);
      } else {
        setError(result.message);
      }
    } catch {
      setError(
        "Could not delete the run. Check your connection and try again.",
      );
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (isDeleting) return;
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
          aria-label={`Delete run: ${label}`}
          disabled={isDeleting}
        >
          {isDeleting ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Trash2 className="size-4" />
          )}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this run?</AlertDialogTitle>
          <AlertDialogDescription>
            &ldquo;{agentRun.description}&rdquo; on {label}. Its steps and
            screenshots are removed too. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>Keep it</AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={handleDelete}
            disabled={isDeleting}
            className="gap-1.5"
          >
            {isDeleting && <Loader2 className="size-4 animate-spin" />}
            {isDeleting ? "Deleting…" : "Delete run"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AgentRunRow({
  agentRun,
  onDeleted,
}: {
  agentRun: AgentRun;
  onDeleted: (id: string) => void;
}) {
  const config = isStopped(agentRun)
    ? stoppedConfig
    : statusConfig[agentRun.status];
  const Icon = config.icon;
  const label = agentRun.app?.metadata.name ?? agentRun.targetInput;

  return (
    <div className="group flex items-center gap-1 rounded-md border border-neutral-200 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900">
      <Link
        href={`/agent-runs/${agentRun.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5"
      >
        <div className="min-w-0 flex-1">
          <div className="group-hover:text-primary truncate text-sm font-medium transition-colors">
            {label}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {agentRun.description}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge
              variant="secondary"
              className={cn(
                config.textColor,
                "flex items-center gap-1 font-normal",
              )}
            >
              <Icon
                className={cn(
                  "size-3",
                  agentRun.status === "RUNNING" && "animate-spin",
                )}
              />
              {config.label}
            </Badge>
            <time
              dateTime={new Date(agentRun.createdAt).toISOString()}
              className="text-xs text-muted-foreground"
              suppressHydrationWarning
            >
              {formatWhen(agentRun.createdAt)}
            </time>
          </div>
        </div>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
      </Link>
      {isDeletable(agentRun) && (
        <div className="pr-2">
          <DeleteRunButton
            agentRun={agentRun}
            label={label}
            onDeleted={onDeleted}
          />
        </div>
      )}
    </div>
  );
}

function AgentRunColumnCard({
  column,
  runs,
  onDeleted,
}: {
  column: AgentRunColumn;
  runs: AgentRun[];
  onDeleted: (id: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const config = columnConfig[column];
  const Icon = config.icon;
  const hidden = runs.length - MOBILE_ROWS;

  return (
    <Card className="flex min-w-0 flex-col">
      <CardHeader className="px-4 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Icon className={`size-5 shrink-0 ${config.textColor}`} />
          <h3 className="min-w-0 truncate font-semibold">{config.label}</h3>
          <Badge variant="secondary" className="shrink-0">
            {runs.length}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">{config.description}</p>
      </CardHeader>
      <CardContent className="px-4 pt-0 lg:max-h-[65vh] lg:overflow-y-auto">
        {runs.length > 0 ? (
          <div className="flex flex-col gap-2">
            {runs.map((agentRun, i) => (
              // Small screens show the first few until "Show all"; from lg
              // up the column scrolls instead.
              <div
                key={agentRun.id}
                className={cn(
                  !showAll && i >= MOBILE_ROWS && "hidden lg:block",
                )}
              >
                <AgentRunRow agentRun={agentRun} onDeleted={onDeleted} />
              </div>
            ))}
            {hidden > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="lg:hidden"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? "Show fewer" : `Show all (${runs.length})`}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-center py-8 text-center text-muted-foreground">
            <AlertCircle className="mr-2 size-4 shrink-0" />
            <span>{config.empty}</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The person's agent runs in three columns, like the capture columns: Active,
 * Completed, Failed / stopped. Queued, failed and stopped runs can be deleted
 * from here; a deleted run leaves the list at once.
 */
export function AgentRunList({ agentRuns }: { agentRuns: AgentRun[] }) {
  const router = useRouter();
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());

  const visible = agentRuns.filter((r) => !deletedIds.has(r.id));
  const byColumn: Record<AgentRunColumn, AgentRun[]> = {
    active: [],
    completed: [],
    failed: [],
  };
  for (const run of visible) byColumn[agentRunColumn(run)].push(run);

  const handleDeleted = (id: string) => {
    setDeletedIds((prev) => new Set(prev).add(id));
    // Refresh the counts (and the next run past the limit) from the server.
    router.refresh();
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Tasks you&apos;ve given the AI agent
          {agentRuns.length >= AGENT_RUN_LIST_LIMIT &&
            ` · showing your latest ${AGENT_RUN_LIST_LIMIT} runs`}
        </p>
        <Button asChild size="sm" variant="outline" className="gap-1.5">
          <Link href="/agent-runs">
            <Plus className="size-4" /> New agent run
          </Link>
        </Button>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-3">
        {COLUMNS.map((column) => (
          <AgentRunColumnCard
            key={column}
            column={column}
            runs={byColumn[column]}
            onDeleted={handleDeleted}
          />
        ))}
      </div>
    </div>
  );
}
