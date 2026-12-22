"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Loader2,
  CheckCircle2,
  Globe,
  Smartphone,
  TabletSmartphone,
} from "lucide-react";

import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { createAgentRun } from "@/lib/actions";
import { TargetKind } from "@/lib/agent-run-target";
import { AppSearchBox } from "./app-search-box";

const DESCRIPTION_MAX_LENGTH = 200;

// What each kind of target asks for. Websites run in a browser on the lab
// machine; iOS apps run on the lab iPhone (installed first when missing);
// Android apps are recorded but not run automatically yet.
const TARGET_KINDS: Array<{
  kind: TargetKind;
  title: string;
  icon: typeof Globe;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    kind: TargetKind.WEBSITE,
    title: "Website",
    icon: Globe,
    label: "Website URL",
    placeholder: "e.g. https://example.com",
    hint: "Runs in a browser on the lab machine.",
  },
  {
    kind: TargetKind.IOS,
    title: "iOS app",
    icon: Smartphone,
    label: "Bundle id or App Store link",
    placeholder:
      "e.g. com.spotify.client or https://apps.apple.com/us/app/id324684580",
    hint: "Runs on an iPhone. If the app is not installed there yet, it is installed from the App Store first (free apps only). Not in the search? Type the bundle id: apps already on the phone, like Settings, work too.",
  },
  {
    kind: TargetKind.ANDROID,
    title: "Android app",
    icon: TabletSmartphone,
    label: "Play Store link or package name",
    placeholder:
      "e.g. https://play.google.com/store/apps/details?id=com.whatsapp",
    hint: "Saved as an agent run, but Android apps are not run automatically yet.",
  },
];

function isTargetKind(value: string): value is TargetKind {
  return TARGET_KINDS.some((t) => t.kind === value);
}

export default function AgentRunsClient() {
  const [targetKind, setTargetKind] = useState<TargetKind>(TargetKind.WEBSITE);
  const [targetInput, setTargetInput] = useState("");
  const [description, setDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const kind =
    TARGET_KINDS.find((t) => t.kind === targetKind) ?? TARGET_KINDS[0];
  const allFilled =
    targetInput.trim().length > 0 && description.trim().length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allFilled || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const result = await createAgentRun({
        targetInput,
        description,
        targetKind,
      });
      if (!result.ok) {
        toast.error(result.message || "Failed to create the agent run.");
        return;
      }
      setSubmitted(true);
    } catch (err) {
      console.error(err);
      toast.error("Failed to create the agent run.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="mx-auto mt-10 max-w-2xl p-8">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 px-6 py-10 text-center">
            <CheckCircle2 className="size-12 text-green-500" />
            <h1 className="text-2xl font-bold tracking-tight">
              Agent run submitted
            </h1>
            <p className="max-w-sm text-muted-foreground">
              We&apos;ll notify you here once this agent run has finished. You
              can track its status from your dashboard.
            </p>
            <Link href="/dashboard">
              <Button>Go to Dashboard</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-10 max-w-2xl space-y-8 p-8">
      <div>
        <h1 className="text-4xl font-extrabold tracking-tight">Agent Runs</h1>
        <p className="mt-2 text-muted-foreground">
          Describe an app or website and a task, and an AI agent will carry out
          the task and record every step.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>New agent run</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-2">
              <Label className="font-bold">What are we testing?</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                value={targetKind}
                onValueChange={(value) => {
                  if (isTargetKind(value)) setTargetKind(value);
                }}
                disabled={isSubmitting}
                className="w-full"
                aria-label="Kind of target"
              >
                {TARGET_KINDS.map((t) => (
                  <ToggleGroupItem
                    key={t.kind}
                    value={t.kind}
                    className="gap-1.5"
                  >
                    <t.icon className="size-4" aria-hidden="true" />
                    {t.title}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            {targetKind !== TargetKind.WEBSITE && (
              <AppSearchBox
                // A fresh search box per platform: no stale results.
                key={targetKind}
                os={targetKind === TargetKind.IOS ? "ios" : "android"}
                disabled={isSubmitting}
                onPick={setTargetInput}
              />
            )}

            <div className="space-y-2">
              <Label htmlFor="targetInput" className="font-bold">
                {kind.label}
              </Label>
              <Input
                id="targetInput"
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder={kind.placeholder}
                disabled={isSubmitting}
              />
              <p className="text-xs text-muted-foreground">{kind.hint}</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="description" className="font-bold">
                What task should be performed?
              </Label>
              <Textarea
                id="description"
                value={description}
                onChange={(e) =>
                  e.target.value.length <= DESCRIPTION_MAX_LENGTH &&
                  setDescription(e.target.value)
                }
                placeholder="e.g. Sign up for an account and add an item to the cart"
                rows={4}
                disabled={isSubmitting}
              />
              <p className="text-right text-xs text-muted-foreground">
                {description.length}/{DESCRIPTION_MAX_LENGTH}
              </p>
            </div>

            <Button type="submit" disabled={!allFilled || isSubmitting}>
              {isSubmitting && <Loader2 className="size-4 animate-spin" />}
              Start Agent Run
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
