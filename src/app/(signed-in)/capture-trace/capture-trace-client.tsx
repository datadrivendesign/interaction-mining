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

import { createCrawlRequest } from "@/lib/actions";
import { CrawlTargetKind } from "@/lib/crawl-target";

const DESCRIPTION_MAX_LENGTH = 200;

// What each kind of target asks for. Websites run in a browser on the lab
// machine; iOS apps run on the lab iPhone (installed first when missing);
// Android apps are recorded but not run automatically yet.
const TARGET_KINDS: Array<{
  kind: CrawlTargetKind;
  title: string;
  icon: typeof Globe;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    kind: CrawlTargetKind.WEBSITE,
    title: "Website",
    icon: Globe,
    label: "Website URL",
    placeholder: "e.g. https://example.com",
    hint: "Runs in a browser on the lab machine.",
  },
  {
    kind: CrawlTargetKind.IOS,
    title: "iOS app",
    icon: Smartphone,
    label: "Bundle id or App Store link",
    placeholder:
      "e.g. com.spotify.client or https://apps.apple.com/us/app/id324684580",
    hint: "Runs on the lab iPhone. If the app is not installed there yet, it is installed from the App Store first (free apps only).",
  },
  {
    kind: CrawlTargetKind.ANDROID,
    title: "Android app",
    icon: TabletSmartphone,
    label: "Play Store link or package name",
    placeholder:
      "e.g. https://play.google.com/store/apps/details?id=com.whatsapp",
    hint: "Recorded as a request; Android apps are not run automatically yet.",
  },
];

function isTargetKind(value: string): value is CrawlTargetKind {
  return TARGET_KINDS.some((t) => t.kind === value);
}

export default function CaptureTraceClient() {
  const [targetKind, setTargetKind] = useState<CrawlTargetKind>(
    CrawlTargetKind.WEBSITE,
  );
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
      const result = await createCrawlRequest({
        targetInput,
        description,
        targetKind,
      });
      if (!result.ok) {
        toast.error(result.message || "Failed to create crawl request.");
        return;
      }
      setSubmitted(true);
    } catch (err) {
      console.error(err);
      toast.error("Failed to create crawl request.");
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
              Trace request submitted
            </h1>
            <p className="max-w-sm text-muted-foreground">
              We&apos;ll notify you here once this trace has been collected. You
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
        <h1 className="text-4xl font-extrabold tracking-tight">
          Capture Trace
        </h1>
        <p className="mt-2 text-muted-foreground">
          Describe an app or website and a task, and we&apos;ll automatically
          capture the interaction trace for you.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Request a capture</CardTitle>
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
              Submit Request
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
