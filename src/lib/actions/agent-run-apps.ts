"use server";

import { prisma } from "@/lib/prisma";
import { requireAuth } from "../auth/auth";
import { isLabMember, roleDenied } from "@/lib/auth/roles";
import {
  APP_SEARCH_LIMIT,
  type AppSearchResult,
  appSearchInputSchema,
  escapeRegex,
  rankAppMatches,
} from "@/lib/agent-runs/app-search";
import { ActionPayload } from "./types";

/**
 * Searches the apps in this deployment's database by name or bundle id, for
 * the agent run form. The lab database holds a copy of ODIM's app list
 * (synced once from prod, December 2026). Lab members only; returns
 * only what the form shows.
 */
export async function searchAgentRunApps(
  input: unknown,
): Promise<ActionPayload<AppSearchResult[]>> {
  const parsed = appSearchInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Type at least 2 characters.", data: null };
  }
  const session = await requireAuth();
  if (!session?.user?.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  if (!isLabMember(session)) {
    return roleDenied("Agent runs are open to lab members only.");
  }

  const { query, os } = parsed.data;
  // Matched literally: see escapeRegex.
  const pattern = escapeRegex(query);
  try {
    // More than the limit, so the ranking can put name prefixes first.
    const apps = await prisma.app.findMany({
      where: {
        os,
        OR: [
          {
            metadata: {
              is: { name: { contains: pattern, mode: "insensitive" } },
            },
          },
          { packageName: { contains: pattern, mode: "insensitive" } },
        ],
      },
      select: { id: true, os: true, packageName: true, metadata: true },
      take: APP_SEARCH_LIMIT * 3,
    });
    const results: AppSearchResult[] = rankAppMatches(
      apps.map((a) => ({
        id: a.id,
        name: a.metadata.name || a.packageName,
        company: a.metadata.company ?? "",
        icon: a.metadata.icon ?? "",
        packageName: a.packageName,
        os,
      })),
      query,
    ).slice(0, APP_SEARCH_LIMIT);
    return { ok: true, message: "Apps found.", data: results };
  } catch (error) {
    console.error("Searching apps for an agent run failed:", error);
    return {
      ok: false,
      message: "Search is not available right now. Type the bundle id instead.",
      data: null,
    };
  }
}
