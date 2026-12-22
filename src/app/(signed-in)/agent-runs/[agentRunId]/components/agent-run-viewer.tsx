"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpDown,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Clock,
  ExternalLink,
  Keyboard,
  Lightbulb,
  Loader2,
  Maximize2,
  MousePointer,
  PlayCircle,
  RefreshCw,
  Sparkles,
  Timer,
  AlertCircle,
  AlertTriangle,
  Brain,
  ImageIcon,
  Gauge,
  Trash2,
} from "lucide-react";
import type {
  AgentRun,
  AgentRunTraceData,
  AgentRunStep,
  AgentRunStepAction,
} from "@/lib/actions/agent-run";
import { deleteAgentRun, stopAgentRun } from "@/lib/actions/agent-run";
import { isDeletable } from "@/lib/agent-runs/list";
import { isStoppable, isStopped } from "@/lib/agent-runs/stop";
import { Button } from "@/components/ui/button";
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
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { describeUrlTarget, isWebsiteUrl } from "@/lib/agent-run-target";
import { UsabilityPanel } from "./usability-panel";

interface AgentRunViewerProps {
  agentRun: AgentRun;
  trace: AgentRunTraceData | null;
  /** The person who started the run, or an admin. */
  canStop: boolean;
}

/**
 * Stops a queued or running run after a confirmation. The button stays
 * disabled while the request is out, so one press sends one request.
 */
function StopRunButton({ agentRunId }: { agentRunId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStop = async () => {
    setIsStopping(true);
    setError(null);
    try {
      const result = await stopAgentRun(agentRunId);
      if (result.ok) {
        setOpen(false);
      } else {
        setError(result.message);
      }
      // Stopped, or it finished meanwhile: either way show the new state.
      router.refresh();
    } catch {
      setError("Could not stop the run. Check your connection and try again.");
    } finally {
      setIsStopping(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (isStopping) return;
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 border-rose-500/30 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400"
        >
          <CircleStop className="size-3.5" />
          Stop run
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop this run?</AlertDialogTitle>
          <AlertDialogDescription>
            The agent stops within about 10 seconds. The steps so far stay on
            this page. You cannot restart it; start a new run instead.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isStopping}>
            Keep running
          </AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={handleStop}
            disabled={isStopping}
            className="gap-1.5"
          >
            {isStopping && <Loader2 className="size-4 animate-spin" />}
            {isStopping ? "Stopping…" : "Stop run"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Deletes a queued, failed or stopped run after a confirmation, then goes
 * back to the dashboard's agent runs. Disabled while the request is out.
 */
function DeleteRunButton({ agentRunId }: { agentRunId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      const result = await deleteAgentRun(agentRunId);
      if (result.ok) {
        router.push("/dashboard?view=agent-runs");
        router.refresh();
        return; // stay disabled while the page changes
      }
      setError(result.message);
      router.refresh();
    } catch {
      setError(
        "Could not delete the run. Check your connection and try again.",
      );
    }
    setIsDeleting(false);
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
          variant="outline"
          size="sm"
          className="h-8 gap-1 border-rose-500/30 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400"
        >
          <Trash2 className="size-3.5" />
          Delete run
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this run?</AlertDialogTitle>
          <AlertDialogDescription>
            Its steps and screenshots are removed too. This cannot be undone.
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

function getActionConfig(action?: AgentRunStepAction) {
  const type = (action?.type || "").toLowerCase();
  switch (type) {
    case "type":
      return {
        label: action?.text ? `Type "${action.text}"` : "Type",
        badgeClass:
          "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20",
        icon: Keyboard,
      };
    case "click":
      return {
        label:
          action?.target?.index !== undefined
            ? `Click #${action.target.index}`
            : "Click",
        badgeClass:
          "bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20",
        icon: MousePointer,
      };
    case "scroll":
      return {
        label: `Scroll ${action?.direction || ""}`.trim() || "Scroll",
        badgeClass:
          "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
        icon: ArrowUpDown,
      };
    case "done":
      return {
        label: "Done",
        badgeClass:
          "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
        icon: CheckCircle2,
      };
    default:
      return {
        label: action?.type || "Action",
        badgeClass:
          "bg-neutral-500/10 text-neutral-600 dark:text-neutral-400 border-neutral-500/20",
        icon: PlayCircle,
      };
  }
}

function formatDuration(
  steps: AgentRunStep[],
  createdAt?: string | Date,
  updatedAt?: string | Date,
): string {
  const totalLatencyMs = steps.reduce((acc, s) => acc + (s.latencyMs || 0), 0);
  if (totalLatencyMs > 0) {
    const totalSec = Math.round(totalLatencyMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins > 0) {
      return `${mins}m ${secs}s`;
    }
    return `${(totalLatencyMs / 1000).toFixed(1)}s`;
  }

  if (createdAt && updatedAt) {
    const diff = new Date(updatedAt).getTime() - new Date(createdAt).getTime();
    if (diff > 0) {
      const totalSec = Math.round(diff / 1000);
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return mins > 0 ? `${mins}m ${secs}s` : `${totalSec}s`;
    }
  }

  return "—";
}

export function AgentRunViewer({
  agentRun,
  trace,
  canStop,
}: AgentRunViewerProps) {
  const router = useRouter();
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showUsability, setShowUsability] = useState(true);

  const steps = trace?.steps || [];
  const stopped = isStopped(agentRun);
  const hasSteps = steps.length > 0;
  const activeStep: AgentRunStep | undefined = steps[activeStepIndex];
  const usability = trace?.usability ?? null;
  // URL-type rows hold both websites and iOS apps (a bundle id or an App
  // Store link); only a real link gets an anchor.
  const urlTarget =
    agentRun.targetType === "URL"
      ? describeUrlTarget(agentRun.targetInput)
      : null;
  const targetKindLabel = urlTarget ? urlTarget.label : "Android app";
  const targetHref = urlTarget
    ? urlTarget.href
    : isWebsiteUrl(agentRun.targetInput)
      ? agentRun.targetInput
      : null;

  // Highest issue severity the judge attached to each step (by step index),
  // so the timeline can mark where the feedback points.
  const issueSeverityByStepIndex = new Map<number, number>();
  for (const issue of usability?.judge?.issues ?? []) {
    const severity = issue.severity ?? 0;
    if (issue.step == null || severity <= 0) continue;
    const idx = steps.findIndex((s) => s.step === issue.step);
    if (idx < 0) continue;
    issueSeverityByStepIndex.set(
      idx,
      Math.max(issueSeverityByStepIndex.get(idx) ?? 0, severity),
    );
  }

  // Keyboard navigation for arrow keys
  useEffect(() => {
    if (!hasSteps) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveStepIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setActiveStepIndex((prev) => Math.min(steps.length - 1, prev + 1));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hasSteps, steps.length]);

  // A running run's steps arrive while you watch (the worker reports them
  // every few seconds). Follow the newest step only if you were already on
  // the last one, so reading an earlier step is never interrupted.
  const isRunning = agentRun.status === "RUNNING";
  const seenStepCount = useRef(steps.length);
  useEffect(() => {
    const before = seenStepCount.current;
    seenStepCount.current = steps.length;
    if (steps.length === 0) return;
    setActiveStepIndex((idx) => {
      if (idx > steps.length - 1) return steps.length - 1;
      if (steps.length > before && idx === before - 1) return steps.length - 1;
      return idx;
    });
  }, [steps.length]);

  // Reload the server data while the run is going (every 10 s while it runs,
  // 15 s while queued, only while the tab is visible), and well before signed
  // screenshot links expire (2 h).
  const everyMs = isRunning
    ? 10_000
    : agentRun.status === "QUEUED"
      ? 15_000
      : 90 * 60_000;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, router]);

  const handleRefresh = () => {
    setIsRefreshing(true);
    router.refresh();
    setTimeout(() => setIsRefreshing(false), 800);
  };

  const durationStr = formatDuration(
    steps,
    agentRun.createdAt,
    agentRun.updatedAt,
  );
  const activeActionConfig = activeStep
    ? getActionConfig(activeStep.action)
    : null;
  const ActiveActionIcon = activeActionConfig?.icon;

  // Render status badge
  const renderStatusBadge = () => {
    if (stopped) {
      return (
        <Badge
          variant="outline"
          className="border-neutral-400/30 bg-neutral-500/10 px-2.5 py-0.5 font-medium text-neutral-600 dark:text-neutral-300"
        >
          <CircleStop className="mr-1 size-3.5" />
          Stopped
        </Badge>
      );
    }
    switch (agentRun.status) {
      case "COMPLETED":
        return (
          <Badge
            variant="outline"
            className="border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-600 dark:text-emerald-400"
          >
            <CheckCircle2 className="mr-1 size-3.5" />
            Completed
          </Badge>
        );
      case "FAILED":
        return (
          <Badge
            variant="outline"
            className="border-rose-500/20 bg-rose-500/10 px-2.5 py-0.5 font-medium text-rose-600 dark:text-rose-400"
          >
            <AlertCircle className="mr-1 size-3.5" />
            Failed
          </Badge>
        );
      case "RUNNING":
        return (
          <Badge
            variant="outline"
            className="border-amber-500/20 bg-amber-500/10 px-2.5 py-0.5 font-medium text-amber-600 dark:text-amber-400"
          >
            <Loader2 className="mr-1 size-3.5 animate-spin" />
            In Progress
          </Badge>
        );
      default:
        return (
          <Badge
            variant="outline"
            className="border-sky-500/20 bg-sky-500/10 px-2.5 py-0.5 font-medium text-sky-600 dark:text-sky-400"
          >
            <Clock className="mr-1 size-3.5" />
            Queued
          </Badge>
        );
    }
  };

  return (
    <div className="container mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6">
      {/* Top Header */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <Link
            href="/dashboard?view=agent-runs"
            className="group inline-flex items-center text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="mr-1.5 size-4 transition-transform group-hover:-translate-x-0.5" />
            Back to Dashboard
          </Link>
          <div className="flex items-center gap-2">
            {usability && (
              <label className="mr-1 flex cursor-pointer items-center gap-2 text-xs font-medium text-muted-foreground select-none">
                <Gauge className="size-3.5" />
                Usability
                <Switch
                  checked={showUsability}
                  onCheckedChange={setShowUsability}
                  aria-label="Show the usability assessment"
                />
              </label>
            )}
            {canStop && isStoppable(agentRun.status) && (
              <StopRunButton agentRunId={agentRun.id} />
            )}
            {canStop && isDeletable(agentRun) && (
              <DeleteRunButton agentRunId={agentRun.id} />
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="h-8 gap-1 text-xs"
            >
              <RefreshCw
                className={cn("size-3.5", isRefreshing && "animate-spin")}
              />
              Refresh
            </Button>
          </div>
        </div>

        {/* Header Metadata Card */}
        <Card className="bg-card/60 border-neutral-200 backdrop-blur-xs dark:border-neutral-800">
          <CardHeader className="p-4 pb-3 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  {renderStatusBadge()}
                  <Badge variant="secondary" className="text-xs font-normal">
                    {targetKindLabel}
                  </Badge>
                  {durationStr !== "—" && (
                    <Badge
                      variant="outline"
                      className="gap-1 text-xs text-muted-foreground"
                    >
                      <Timer className="size-3" />
                      {durationStr}
                    </Badge>
                  )}
                  {hasSteps && (
                    <Badge
                      variant="outline"
                      className="text-xs text-muted-foreground"
                    >
                      {steps.length} {steps.length === 1 ? "step" : "steps"}
                    </Badge>
                  )}
                </div>
                <h1 className="mt-1 truncate text-lg font-bold tracking-tight sm:text-xl">
                  {agentRun.description}
                </h1>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground sm:text-sm">
                  <span>Target:</span>
                  {targetHref ? (
                    <a
                      href={targetHref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary inline-flex items-center gap-1 font-mono break-all hover:underline"
                    >
                      {agentRun.targetInput}
                      <ExternalLink className="size-3 shrink-0" />
                    </a>
                  ) : (
                    <span className="font-mono break-all text-foreground">
                      {agentRun.targetInput}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </CardHeader>

          {/* Key Findings Box */}
          {trace?.findings && trace.findings.length > 0 && (
            <CardContent className="px-4 pt-0 pb-4 sm:px-5">
              <div className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3 text-xs sm:text-sm">
                <div className="mb-1.5 flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                  <Lightbulb className="size-4 shrink-0 text-amber-500" />
                  <span>Agent Findings ({trace.findings.length})</span>
                </div>
                <ul className="list-inside list-disc space-y-1 pl-1 text-muted-foreground">
                  {trace.findings.map((finding, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {finding}
                    </li>
                  ))}
                </ul>
              </div>
            </CardContent>
          )}
        </Card>
      </div>

      {/* Usability: measured numbers + the judge's reading, toggled from the header */}
      {usability && showUsability && (
        <UsabilityPanel
          usability={usability}
          steps={steps}
          onSelectStep={setActiveStepIndex}
        />
      )}

      {/* Main Content Area */}
      {!hasSteps ? (
        /* Empty / Error State */
        <Card className="border-neutral-200 p-8 text-center sm:p-12 dark:border-neutral-800">
          <div className="mx-auto flex max-w-md flex-col items-center gap-4">
            {stopped ? (
              <>
                <div className="rounded-full border border-neutral-400/30 bg-neutral-500/10 p-3 text-neutral-500">
                  <CircleStop className="size-8" />
                </div>
                <div className="flex flex-col gap-1">
                  <h2 className="text-lg font-semibold">Agent Run Stopped</h2>
                  <p className="text-sm text-muted-foreground">
                    {agentRun.error ?? "This run was stopped."} It ended before
                    recording any steps.
                  </p>
                </div>
              </>
            ) : agentRun.status === "FAILED" || trace?.error ? (
              <>
                <div className="rounded-full border border-rose-500/20 bg-rose-500/10 p-3 text-rose-500">
                  <AlertTriangle className="size-8" />
                </div>
                <div className="flex flex-col gap-1">
                  <h2 className="text-lg font-semibold">Agent Run Failed</h2>
                  <p className="text-sm text-muted-foreground">
                    The agent run hit an error before completing or capturing
                    interaction steps.
                  </p>
                </div>
                {(trace?.error || agentRun.error) && (
                  <div className="w-full rounded-md border border-rose-200 bg-rose-50 p-3 text-left font-mono text-xs break-words whitespace-pre-wrap text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                    {trace?.error || agentRun.error}
                  </div>
                )}
                <div className="bg-muted/40 w-full space-y-1.5 rounded-md border p-3.5 text-left text-xs text-muted-foreground">
                  <div className="font-medium text-foreground">
                    Troubleshooting Tips:
                  </div>
                  {targetKindLabel === "iOS app" ? (
                    <>
                      <div>
                        • The lab iPhone runs one task at a time: a benchmark
                        run, the phone remote page, or another request may be
                        holding it. Wait and submit again.
                      </div>
                      <div>
                        • WebDriverAgent must be running on the lab machine (the
                        admin starts it with{" "}
                        <code className="font-mono">dcc wda</code>).
                      </div>
                      <div>
                        • Only free App Store apps can be installed
                        automatically; a paid app has to be installed on the
                        phone by hand first.
                      </div>
                      <div>
                        • Apps that need an account end as &quot;needs
                        help&quot;: the agent never signs in.
                      </div>
                      <div>
                        • &quot;Stuck in a cycle&quot; means the agent kept
                        alternating between the same screens; the step list
                        shows where, and the Usability panel notes the loop.
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        • Ensure the target URL is accessible without login or
                        bot detection.
                      </div>
                      <div>
                        • Verify that the DCC worker daemon on D3PO/host is
                        active and reachable.
                      </div>
                      <div>
                        • Check the requested goal description for clarity.
                      </div>
                    </>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="bg-primary/10 border-primary/20 text-primary rounded-full border p-3">
                  <Loader2 className="size-8 animate-spin" />
                </div>
                <div className="flex flex-col gap-1">
                  <h2 className="text-lg font-semibold">
                    {agentRun.status === "RUNNING"
                      ? "Agent Run In Progress"
                      : "Agent Run Queued"}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {agentRun.status === "QUEUED" &&
                    agentRun.targetType !== "URL"
                      ? "Android app targets are not run automatically yet: only websites and iOS apps are handed to the DCC worker. This run stays queued until an Android device worker picks it up."
                      : "The agent is working on this task. Screenshots, step-by-step reasoning and the usability assessment will appear here as soon as they are available."}
                  </p>
                </div>
                <Button
                  onClick={handleRefresh}
                  disabled={isRefreshing}
                  className="mt-2 gap-2"
                >
                  <RefreshCw
                    className={cn("size-4", isRefreshing && "animate-spin")}
                  />
                  Check Status
                </Button>
              </>
            )}
          </div>
        </Card>
      ) : (
        /* Steps View: Split Layout */
        <div className="flex flex-col gap-4">
          {isRunning && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 sm:text-sm dark:text-amber-400"
            >
              <Loader2 className="size-4 shrink-0 animate-spin" />
              <span>
                Running: step {steps.length} so far. The usability assessment
                comes when the run finishes.
              </span>
            </div>
          )}
          {/* Quick Step Pills */}
          <div className="flex scrollbar-thin items-center gap-1.5 overflow-x-auto pb-1">
            <span className="mr-1 shrink-0 text-xs font-medium text-muted-foreground">
              Steps:
            </span>
            {steps.map((s, idx) => {
              const isSelected = idx === activeStepIndex;
              const cfg = getActionConfig(s.action);
              const StepIcon = cfg.icon;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setActiveStepIndex(idx)}
                  className={cn(
                    "flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-all",
                    isSelected
                      ? "bg-primary text-primary-foreground border-primary scale-105 shadow-xs"
                      : "border-border bg-background text-muted-foreground hover:border-neutral-400 hover:text-foreground dark:hover:border-neutral-600",
                  )}
                >
                  <StepIcon className="size-3" />
                  <span>Step {idx + 1}</span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            {/* Left Panel: Step Navigation Timeline */}
            <div className="flex flex-col gap-3 lg:col-span-5">
              <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                <span className="font-semibold tracking-wider uppercase">
                  Timeline & Thoughts ({steps.length})
                </span>
                <span>Select a step to inspect</span>
              </div>

              <div className="flex max-h-[750px] flex-col gap-3 overflow-y-auto pr-1">
                {steps.map((step, idx) => {
                  const isSelected = idx === activeStepIndex;
                  const actionCfg = getActionConfig(step.action);
                  const Icon = actionCfg.icon;

                  return (
                    <div
                      key={idx}
                      onClick={() => setActiveStepIndex(idx)}
                      className={cn(
                        "flex cursor-pointer flex-col gap-2.5 rounded-lg border p-3.5 text-left transition-all",
                        isSelected
                          ? "border-primary bg-primary/5 ring-primary/30 shadow-xs ring-1"
                          : "border-border bg-card hover:border-neutral-300 hover:bg-neutral-50 dark:hover:border-neutral-700 dark:hover:bg-neutral-900/40",
                      )}
                    >
                      {/* Step Header */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={cn(
                              "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                              isSelected
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground",
                            )}
                          >
                            {idx + 1}
                          </span>
                          <Badge
                            variant="outline"
                            className={cn(
                              "gap-1 truncate px-2 py-0.5 text-xs font-normal",
                              actionCfg.badgeClass,
                            )}
                          >
                            <Icon className="size-3 shrink-0" />
                            <span className="truncate">{actionCfg.label}</span>
                          </Badge>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {(issueSeverityByStepIndex.get(idx) ?? 0) > 0 && (
                            <Badge
                              variant="outline"
                              title="The usability judge reported an issue at this step"
                              className={cn(
                                "gap-1 px-1.5 py-0 text-[11px] font-normal",
                                (issueSeverityByStepIndex.get(idx) ?? 0) >= 3
                                  ? "border-rose-500/20 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                                  : "border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400",
                              )}
                            >
                              <Gauge className="size-3" />
                              issue
                            </Badge>
                          )}
                          {step.latencyMs !== undefined && (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {(step.latencyMs / 1000).toFixed(1)}s
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Reasoning */}
                      {step.reason && (
                        <div className="rounded-md border border-neutral-100 bg-background/60 p-2.5 text-xs leading-relaxed text-foreground/90 dark:border-neutral-800">
                          <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400">
                            <Brain className="size-3" />
                            <span>Reasoning</span>
                          </div>
                          <p>{step.reason}</p>
                        </div>
                      )}

                      {/* Reflection */}
                      {step.reflection && (
                        <div className="rounded-md border border-neutral-100 bg-background/40 p-2 text-xs leading-relaxed text-muted-foreground dark:border-neutral-800">
                          <div className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                            <Sparkles className="size-3" />
                            <span>Reflection</span>
                          </div>
                          <p>{step.reflection}</p>
                        </div>
                      )}

                      {/* Action Details */}
                      {step.action && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted-foreground">
                          {step.action.type === "type" && step.action.text && (
                            <span className="bg-muted max-w-full truncate rounded px-1.5 py-0.5 font-mono">
                              Input: &ldquo;{step.action.text}&rdquo;
                            </span>
                          )}
                          {step.action.type === "click" &&
                            step.action.target && (
                              <span className="bg-muted max-w-full truncate rounded px-1.5 py-0.5 font-mono">
                                Target:{" "}
                                {step.action.target.index !== undefined
                                  ? `index #${step.action.target.index}`
                                  : JSON.stringify(step.action.target)}
                              </span>
                            )}
                          {step.action.type === "done" &&
                            (step.action.reason || step.action.status) && (
                              <span className="max-w-full truncate rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400">
                                {step.action.reason || step.action.status}
                              </span>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Panel: Step Screenshot */}
            <div className="sticky top-4 flex flex-col gap-3 lg:col-span-7">
              <Card className="overflow-hidden border-neutral-200 dark:border-neutral-800">
                {/* Screenshot Header with Controls */}
                <CardHeader className="bg-muted/20 flex flex-row items-center justify-between gap-2 space-y-0 border-b p-3.5 sm:p-4">
                  <div className="flex min-w-0 items-center gap-2">
                    <CardTitle className="truncate text-sm font-semibold">
                      Step {activeStepIndex + 1} of {steps.length}
                    </CardTitle>
                    {activeActionConfig && ActiveActionIcon && (
                      <Badge
                        variant="outline"
                        className={cn(
                          "hidden gap-1 px-2 py-0.5 text-xs font-normal sm:inline-flex",
                          activeActionConfig.badgeClass,
                        )}
                      >
                        <ActiveActionIcon className="size-3" />
                        {activeActionConfig.label}
                      </Badge>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <div className="flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="icon"
                        className="size-7"
                        onClick={() =>
                          setActiveStepIndex((prev) => Math.max(0, prev - 1))
                        }
                        disabled={activeStepIndex === 0}
                        title="Previous Step (Left Arrow)"
                      >
                        <ChevronLeft className="size-4" />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        className="size-7"
                        onClick={() =>
                          setActiveStepIndex((prev) =>
                            Math.min(steps.length - 1, prev + 1),
                          )
                        }
                        disabled={activeStepIndex === steps.length - 1}
                        title="Next Step (Right Arrow)"
                      >
                        <ChevronRight className="size-4" />
                      </Button>
                    </div>

                    <div className="hidden items-center gap-1 font-mono text-[11px] text-muted-foreground sm:flex">
                      <kbd className="bg-muted rounded border px-1.5 py-0.5">
                        ←
                      </kbd>
                      <kbd className="bg-muted rounded border px-1.5 py-0.5">
                        →
                      </kbd>
                    </div>

                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      onClick={() => setIsFullscreenOpen(true)}
                      disabled={!activeStep?.screenshotUrl}
                      title="View Fullscreen"
                    >
                      <Maximize2 className="size-4" />
                    </Button>
                  </div>
                </CardHeader>

                {/* Screenshot Display */}
                <CardContent className="flex max-h-[700px] min-h-[440px] flex-col items-center justify-center bg-neutral-950 p-3 sm:p-4">
                  {activeStep?.screenshotUrl ? (
                    <div
                      className="group relative flex h-full max-h-[640px] w-full cursor-zoom-in items-center justify-center overflow-hidden rounded"
                      onClick={() => setIsFullscreenOpen(true)}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeStep.screenshotUrl}
                        alt={`Screenshot for step ${activeStep.step + 1}`}
                        className="mx-auto max-h-[620px] w-auto max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                      />
                      <div className="pointer-events-none absolute right-3 bottom-3 flex items-center gap-1.5 rounded-md bg-black/70 px-2.5 py-1 text-[11px] text-white opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100">
                        <Maximize2 className="size-3" />
                        Click to enlarge
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-2 p-8 text-center text-neutral-400">
                      <ImageIcon className="size-12 opacity-30" />
                      <p className="text-sm">
                        {isRunning
                          ? "Uploading screenshot…"
                          : "No screenshot captured for this step."}
                      </p>
                    </div>
                  )}
                </CardContent>

                {/* Screenshot Footer */}
                {activeStep && (
                  <div className="bg-muted/10 flex flex-wrap items-center justify-between gap-2 border-t p-3 text-xs text-muted-foreground">
                    <div className="flex items-center gap-2 truncate">
                      {activeStep.latencyMs !== undefined && (
                        <span>
                          Latency: {(activeStep.latencyMs / 1000).toFixed(2)}s
                        </span>
                      )}
                      {activeStep.capturedAt && (
                        <span>
                          • Captured at:{" "}
                          {new Date(activeStep.capturedAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px]">
                      Action: {activeActionConfig?.label}
                    </div>
                  </div>
                )}
              </Card>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Screenshot Modal */}
      <Dialog open={isFullscreenOpen} onOpenChange={setIsFullscreenOpen}>
        <DialogContent className="flex max-h-[95vh] w-[95vw] max-w-6xl flex-col gap-3 p-4">
          <DialogHeader className="flex flex-row items-center justify-between border-b pb-2">
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <span>Step {activeStepIndex + 1} Screenshot</span>
              {activeActionConfig && (
                <Badge
                  variant="outline"
                  className={cn(
                    "text-xs font-normal",
                    activeActionConfig.badgeClass,
                  )}
                >
                  {activeActionConfig.label}
                </Badge>
              )}
            </DialogTitle>
            <div className="flex items-center gap-1 pr-6">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  setActiveStepIndex((prev) => Math.max(0, prev - 1))
                }
                disabled={activeStepIndex === 0}
              >
                <ChevronLeft className="mr-1 size-3.5" />
                Prev
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  setActiveStepIndex((prev) =>
                    Math.min(steps.length - 1, prev + 1),
                  )
                }
                disabled={activeStepIndex === steps.length - 1}
              >
                Next
                <ChevronRight className="ml-1 size-3.5" />
              </Button>
            </div>
          </DialogHeader>

          <div className="flex max-h-[80vh] min-h-[500px] flex-1 items-center justify-center overflow-hidden rounded-md bg-black/95 p-2">
            {activeStep?.screenshotUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={activeStep.screenshotUrl}
                alt={`Full size screenshot step ${activeStep.step + 1}`}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="text-sm text-neutral-400">
                No screenshot available
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
