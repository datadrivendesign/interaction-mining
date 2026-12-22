"use client";

import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { type DashboardView, parseDashboardView } from "./dashboard-view";

/**
 * One set of columns at a time: the person's captures, or their agent runs.
 * The tab lives in `?view=`, so a refresh or the back button from a run page
 * lands on the same one. Switching only rewrites the URL (no server
 * round-trip): both tabs' data is already on the page.
 */
export function DashboardTabs({
  initialView,
  captureCount,
  agentRunCount,
  captures,
  agentRuns,
}: {
  initialView: DashboardView;
  captureCount: number;
  agentRunCount: number;
  captures: React.ReactNode;
  agentRuns: React.ReactNode;
}) {
  const [view, setView] = useState<DashboardView>(initialView);

  const handleChange = (next: string) => {
    const value = parseDashboardView(next);
    setView(value);
    const url = new URL(window.location.href);
    if (value === "captures") url.searchParams.delete("view");
    else url.searchParams.set("view", value);
    window.history.replaceState(window.history.state, "", url);
  };

  return (
    <Tabs value={view} onValueChange={handleChange} className="min-w-0">
      <TabsList className="mb-2">
        <TabsTrigger value="captures" className="gap-2">
          Captures
          <Badge variant="secondary" className="px-1.5 font-normal">
            {captureCount}
          </Badge>
        </TabsTrigger>
        <TabsTrigger value="agent-runs" className="gap-2">
          Agent runs
          <Badge variant="secondary" className="px-1.5 font-normal">
            {agentRunCount}
          </Badge>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="captures" className="mt-2">
        {captures}
      </TabsContent>
      <TabsContent value="agent-runs" className="mt-2">
        {agentRuns}
      </TabsContent>
    </Tabs>
  );
}
