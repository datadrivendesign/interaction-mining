"use client";

import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  Footprints,
  Gauge,
  HelpCircle,
  Route,
  ThumbsUp,
  Timer,
  Wrench,
  XCircle,
} from "lucide-react";

import type {
  AgentRunStep,
  AgentRunUsability,
  AgentRunUsabilityIssue,
} from "@/lib/actions/agent-run";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface UsabilityPanelProps {
  usability: AgentRunUsability;
  steps: AgentRunStep[];
  onSelectStep: (index: number) => void;
}

const SEVERITY: Record<number, { label: string; className: string }> = {
  0: {
    label: "Not a problem",
    className:
      "bg-neutral-500/10 text-neutral-600 dark:text-neutral-400 border-neutral-500/20",
  },
  1: {
    label: "Cosmetic",
    className: "bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/20",
  },
  2: {
    label: "Minor",
    className:
      "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20",
  },
  3: {
    label: "Major",
    className:
      "bg-orange-500/10 text-orange-700 dark:text-orange-400 border-orange-500/20",
  },
  4: {
    label: "Catastrophic",
    className:
      "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20",
  },
};

function severityOf(issue: AgentRunUsabilityIssue) {
  const s = typeof issue.severity === "number" ? issue.severity : 2;
  return SEVERITY[Math.min(4, Math.max(0, Math.round(s)))];
}

function formatMs(ms: number | undefined): string {
  if (!ms || ms <= 0) return "—";
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function easeLabel(ease: number | null | undefined): string {
  if (ease == null) return "not rated";
  if (ease <= 2) return "difficult";
  if (ease === 3) return "somewhat difficult";
  if (ease === 4) return "neutral";
  if (ease === 5) return "somewhat easy";
  return "easy";
}

function lostnessLabel(value: number | null | undefined): string {
  if (value == null) return "needs the judge's minimum screens";
  if (value < 0.4) return "not lost";
  if (value <= 0.5) return "borderline";
  return "lost";
}

function completionBadge(
  judged: "yes" | "partial" | "no" | null | undefined,
  outcome: string,
) {
  if (judged === "yes") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
      >
        <CheckCircle2 className="size-3" /> Completed
      </Badge>
    );
  }
  if (judged === "partial") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-400"
      >
        <AlertTriangle className="size-3" /> Partially completed
      </Badge>
    );
  }
  if (judged === "no") {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-rose-500/20 bg-rose-500/10 text-rose-700 dark:text-rose-400"
      >
        <XCircle className="size-3" /> Not completed
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-muted-foreground">
      <HelpCircle className="size-3" /> Agent reported: {outcome}
    </Badge>
  );
}

function Tile({
  icon: Icon,
  label,
  value,
  hint,
  tone = "neutral",
}: {
  icon: typeof Gauge;
  label: string;
  value: string;
  hint?: string;
  tone?: "neutral" | "good" | "warn" | "bad";
}) {
  const toneClass = {
    neutral: "text-foreground",
    good: "text-emerald-600 dark:text-emerald-400",
    warn: "text-amber-600 dark:text-amber-400",
    bad: "text-rose-600 dark:text-rose-400",
  }[tone];
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-neutral-200 bg-background/60 p-3 dark:border-neutral-800">
      <div className="flex items-center gap-1.5 text-[11px] tracking-wider text-muted-foreground uppercase">
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <div className={cn("text-lg leading-tight font-semibold", toneClass)}>
        {value}
      </div>
      {hint && (
        <div className="text-[11px] leading-snug text-muted-foreground">
          {hint}
        </div>
      )}
    </div>
  );
}

function StepChip({
  stepNumber,
  steps,
  onSelectStep,
}: {
  stepNumber: number | null | undefined;
  steps: AgentRunStep[];
  onSelectStep: (index: number) => void;
}) {
  if (stepNumber == null) return null;
  const index = steps.findIndex((s) => s.step === stepNumber);
  if (index < 0) {
    return (
      <span className="font-mono text-[11px] text-muted-foreground">
        step {stepNumber + 1}
      </span>
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 px-2 font-mono text-[11px]"
      onClick={() => onSelectStep(index)}
    >
      Step {index + 1}
    </Button>
  );
}

export function UsabilityPanel({
  usability,
  steps,
  onSelectStep,
}: UsabilityPanelProps) {
  const { metrics, judge } = usability;
  const ease = judge?.easeOfUse ?? null;
  const issues = judge?.issues ?? [];
  const obstacles = judge?.obstacles ?? [];
  const strengths = judge?.strengths ?? [];
  const problems = issues.filter((it) => (it.severity ?? 0) > 0);

  return (
    <Card className="border-neutral-200 dark:border-neutral-800">
      <CardHeader className="flex flex-col gap-2 p-4 pb-3 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="text-primary size-4" />
            <h2 className="text-base font-semibold">Usability assessment</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {completionBadge(judge?.taskCompleted, metrics.outcome)}
            {judge && ease != null && (
              <Badge variant="secondary" className="gap-1 font-normal">
                <ThumbsUp className="size-3" />
                Ease {ease}/7 · {easeLabel(ease)}
              </Badge>
            )}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Numbers come straight from the trace. The completion verdict, ease
          rating, obstacles and issues are an automated reading by{" "}
          {usability.model ? (
            <span className="font-mono">{usability.model}</span>
          ) : (
            "a vision model"
          )}
          {usability.assessedAt &&
            ` on ${new Date(usability.assessedAt).toLocaleString()}`}
          ; treat them as a first pass, not a finding.
        </p>
        {usability.error && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs text-amber-700 dark:text-amber-400">
            The model&apos;s assessment is missing: {usability.error}. The
            measured numbers below are still valid.
          </div>
        )}
        {metrics.loop && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs text-amber-700 dark:text-amber-400">
            The agent went back and forth between the same screens{" "}
            {metrics.loop.count} times (steps {metrics.loop.firstStep + 1}–
            {metrics.loop.lastStep + 1}), repeating{" "}
            <span className="font-mono">
              {metrics.loop.actions.join(" / ")}
            </span>
            . That is usually a tap landing somewhere other than the control the
            agent named, not an interface problem; read any issue the model
            reports at those steps with that in mind.
          </div>
        )}
      </CardHeader>

      <CardContent className="flex flex-col gap-5 px-4 pt-0 pb-5 sm:px-5">
        {/* Effectiveness · efficiency · errors */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <Tile
            icon={CheckCircle2}
            label="Task outcome"
            value={
              metrics.completed ? "Success" : metrics.outcome.replace(/_/g, " ")
            }
            hint={
              judge?.taskCompleted &&
              judge.taskCompleted !== (metrics.completed ? "yes" : "no")
                ? `Judge says: ${judge.taskCompleted}`
                : metrics.claimedStatus
                  ? `Agent claimed: ${metrics.claimedStatus}`
                  : undefined
            }
            tone={metrics.completed ? "good" : "bad"}
          />
          <Tile
            icon={Timer}
            label="Time on task"
            value={formatMs(metrics.durationMs)}
            hint={`${formatMs(metrics.thinkMs)} of it thinking`}
          />
          <Tile
            icon={Footprints}
            label="Actions"
            value={String(metrics.actionCount)}
            hint={
              metrics.minimumSteps != null
                ? `minimum ${metrics.minimumSteps}${metrics.excessSteps ? ` · ${metrics.excessSteps} extra` : ""}`
                : `${metrics.stepCount} steps in all`
            }
            tone={
              metrics.excessSteps && metrics.excessSteps > 2
                ? "warn"
                : "neutral"
            }
          />
          <Tile
            icon={Route}
            label="Screens"
            value={`${metrics.distinctScreens} / ${metrics.screensVisited}`}
            hint={`distinct / visited${metrics.minimumScreens != null ? ` · minimum ${metrics.minimumScreens}` : ""}`}
          />
          <Tile
            icon={Gauge}
            label="Lostness"
            value={metrics.lostness != null ? metrics.lostness.toFixed(2) : "—"}
            hint={lostnessLabel(metrics.lostness)}
            tone={
              metrics.lostness == null
                ? "neutral"
                : metrics.lostness < 0.4
                  ? "good"
                  : metrics.lostness <= 0.5
                    ? "warn"
                    : "bad"
            }
          />
          <Tile
            icon={Bug}
            label="Errors"
            value={String(metrics.deadActions + metrics.executionFailures)}
            hint={`${metrics.deadActions} no-effect · ${metrics.executionFailures} failed · ${metrics.backtracks} backtracks · ${metrics.repeatedActions} repeats`}
            tone={
              metrics.deadActions + metrics.executionFailures > 0
                ? "warn"
                : "good"
            }
          />
        </div>

        {metrics.helpRequested && (
          <div className="rounded-md border border-sky-500/30 bg-sky-500/5 p-2.5 text-xs text-sky-700 dark:text-sky-400">
            The agent stopped to ask for help (a sign-in wall, a captcha, or
            missing information). Count that as a blocked task, not a failed
            interface, until a person has looked at the step.
          </div>
        )}

        {judge && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Completion + ease rationale */}
            <div className="flex flex-col gap-3 text-sm">
              {judge.completionRationale && (
                <div>
                  <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                    Completion
                  </div>
                  <p className="leading-relaxed text-foreground/90">
                    {judge.completionRationale}
                  </p>
                </div>
              )}
              {ease != null && (
                <div>
                  <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                    Ease of use (Single Ease Question)
                  </div>
                  <div
                    className="mb-1 flex items-center gap-1.5"
                    aria-label={`Ease ${ease} of 7`}
                  >
                    {Array.from({ length: 7 }, (_, i) => (
                      <span
                        key={i}
                        className={cn(
                          "size-2.5 rounded-full border",
                          i < ease
                            ? "bg-primary border-primary"
                            : "border-neutral-300 bg-transparent dark:border-neutral-700",
                        )}
                      />
                    ))}
                    <span className="ml-1 text-xs text-muted-foreground">
                      {ease}/7 · {easeLabel(ease)}
                    </span>
                  </div>
                  {judge.easeRationale && (
                    <p className="leading-relaxed text-foreground/90">
                      {judge.easeRationale}
                    </p>
                  )}
                </div>
              )}
              {judge.summary && (
                <div>
                  <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                    Summary for the designer
                  </div>
                  <p className="leading-relaxed text-foreground/90">
                    {judge.summary}
                  </p>
                </div>
              )}
              {strengths.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                    What worked
                  </div>
                  <ul className="list-inside list-disc space-y-1 text-foreground/90">
                    {strengths.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Obstacles + issues to fix */}
            <div className="flex flex-col gap-3 text-sm">
              {obstacles.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] tracking-wider text-muted-foreground uppercase">
                    Where progress stalled ({obstacles.length})
                  </div>
                  <ul className="flex flex-col gap-1.5">
                    {obstacles.map((o, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <StepChip
                          stepNumber={o.step}
                          steps={steps}
                          onSelectStep={onSelectStep}
                        />
                        <span className="leading-snug text-foreground/90">
                          {o.kind && (
                            <span className="mr-1 text-muted-foreground">
                              [{o.kind}]
                            </span>
                          )}
                          {o.description}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] tracking-wider text-muted-foreground uppercase">
                  <Wrench className="size-3.5" />
                  Feedback: issues to fix ({problems.length})
                </div>
                {problems.length === 0 ? (
                  <p className="text-muted-foreground">
                    No design problems reported for this run.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {problems.map((issue, i) => {
                      const sev = severityOf(issue);
                      return (
                        <li
                          key={i}
                          className="flex flex-col gap-1.5 rounded-md border border-neutral-200 p-3 dark:border-neutral-800"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className={cn(
                                "text-[11px] font-normal",
                                sev.className,
                              )}
                            >
                              {sev.label}
                            </Badge>
                            {issue.heuristicLabel && (
                              <Badge
                                variant="secondary"
                                className="text-[11px] font-normal"
                              >
                                {issue.heuristicLabel}
                              </Badge>
                            )}
                            <StepChip
                              stepNumber={issue.step}
                              steps={steps}
                              onSelectStep={onSelectStep}
                            />
                          </div>
                          {issue.problem && (
                            <p className="leading-snug text-foreground/90">
                              {issue.problem}
                            </p>
                          )}
                          {issue.fix && (
                            <p className="leading-snug text-muted-foreground">
                              <span className="font-medium text-foreground/80">
                                Fix:{" "}
                              </span>
                              {issue.fix}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
