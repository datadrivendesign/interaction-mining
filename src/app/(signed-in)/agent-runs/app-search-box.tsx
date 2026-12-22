"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Loader2 } from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Label } from "@/components/ui/label";
import { searchAgentRunApps } from "@/lib/actions/agent-run-apps";
import {
  APP_SEARCH_MIN_LENGTH,
  type AppSearchResult,
  appTargetValue,
} from "@/lib/agent-runs/app-search";

const DEBOUNCE_MS = 250;

/**
 * Optional search over the apps in the database. Picking a result calls
 * `onPick` with the value for the target field; the field itself stays the
 * only thing the form submits, so typing a bundle id by hand always works.
 */
export function AppSearchBox({
  os,
  disabled,
  onPick,
}: {
  os: "ios" | "android";
  disabled: boolean;
  onPick: (targetValue: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AppSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may update the list; older answers are dropped.
  const requestId = useRef(0);

  const trimmed = query.trim();
  const active = trimmed.length >= APP_SEARCH_MIN_LENGTH;

  useEffect(() => {
    const id = ++requestId.current;
    if (!active) {
      setResults([]);
      setError(null);
      setIsSearching(false);
      return;
    }
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await searchAgentRunApps({ query: trimmed, os });
        if (id !== requestId.current) return;
        if (res.ok) {
          setResults(res.data);
          setError(null);
        } else {
          setResults([]);
          setError(res.message);
        }
      } catch {
        if (id !== requestId.current) return;
        setResults([]);
        setError(
          "Search is not available right now. Type the bundle id instead.",
        );
      } finally {
        if (id === requestId.current) setIsSearching(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, os, active]);

  const pick = (app: AppSearchResult) => {
    onPick(appTargetValue(app));
    setQuery("");
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="appSearch" className="font-bold">
        Find an app{" "}
        <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Command
        shouldFilter={false}
        className="h-auto rounded-md border border-neutral-200 dark:border-neutral-800"
      >
        <div className="relative">
          <CommandInput
            id="appSearch"
            value={query}
            onValueChange={setQuery}
            placeholder="Search by name or bundle id…"
            disabled={disabled}
            aria-label="Search apps"
          />
          {isSearching && (
            <Loader2 className="absolute top-3 right-3 size-4 animate-spin text-muted-foreground" />
          )}
        </div>
        {active && (
          <CommandList className="max-h-72">
            {error ? (
              <p role="alert" className="px-3 py-4 text-sm text-rose-600">
                {error}
              </p>
            ) : (
              !isSearching && (
                <CommandEmpty>
                  No matching apps. Type the bundle id below.
                </CommandEmpty>
              )
            )}
            {results.map((app) => (
              <CommandItem
                key={app.id}
                value={app.id}
                onSelect={() => pick(app)}
                className="cursor-pointer gap-3"
              >
                {app.icon ? (
                  <Image
                    src={app.icon}
                    alt=""
                    width={32}
                    height={32}
                    sizes="32px"
                    className="size-8 shrink-0 rounded-md object-cover"
                  />
                ) : (
                  <div className="size-8 shrink-0 rounded-md bg-neutral-200 dark:bg-neutral-800" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{app.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {[app.company, app.packageName].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </CommandItem>
            ))}
          </CommandList>
        )}
      </Command>
    </div>
  );
}
