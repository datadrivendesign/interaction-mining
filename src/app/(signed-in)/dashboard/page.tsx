import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { User, CaptureStatus } from "@prisma/client";

import { Button } from "@/components/ui/button";

import { auth } from "@/lib/auth/auth";
import { isLabMember } from "@/lib/auth/roles";
import {
  getCaptureCounts,
  getCapturesPaginated,
  getCrawlRequestsForUser,
} from "@/lib/actions";
import {
  CaptureCardColumns,
  NoCapturesCard,
} from "./components/capture-card-columns";
import { COLUMN_QUERY_STATUSES } from "./components/config";
import { ProfileCard } from "./components/profile-card";
import { CrawlRequestList } from "./components/crawl-request-list";

export default async function Page() {
  const session = await auth();

  if (!session?.user) {
    redirect("/sign-in?callbackUrl=/dashboard");
  }

  const user = session.user as User;

  const [
    captureCountsData,
    createdCapturesPaginatedData,
    processingCapturesPaginatedData,
    reviewingCapturesPaginatedData,
    crawlRequestsData,
  ] = await Promise.all([
    getCaptureCounts({ userId: user.id }),
    getCapturesPaginated({
      userId: user.id,
      status: CaptureStatus.CREATED,
      limit: 10,
      includes: { app: true, task: true },
    }),
    getCapturesPaginated({
      userId: user.id,
      status: CaptureStatus.PROCESSING,
      limit: 10,
      includes: { app: true, task: true },
    }),
    getCapturesPaginated({
      userId: user.id,
      status: COLUMN_QUERY_STATUSES[CaptureStatus.REVIEWING],
      limit: 10,
      includes: { app: true, task: true },
    }),
    // Capture Trace is lab-only: everyone else gets no crawl card and no query.
    isLabMember(session)
      ? getCrawlRequestsForUser(user.id)
      : Promise.resolve({ ok: true as const, message: "", data: [] }),
  ]);

  if (
    !captureCountsData.ok ||
    !createdCapturesPaginatedData.ok ||
    !processingCapturesPaginatedData.ok ||
    !reviewingCapturesPaginatedData.ok ||
    !crawlRequestsData.ok
  ) {
    if (!captureCountsData.ok) {
      console.error(
        "Failed to fetch capture counts:",
        captureCountsData.message,
      );
    }
    if (!createdCapturesPaginatedData.ok) {
      console.error(
        "Failed to fetch created captures:",
        createdCapturesPaginatedData.message,
      );
    }
    if (!processingCapturesPaginatedData.ok) {
      console.error(
        "Failed to fetch processing captures:",
        processingCapturesPaginatedData.message,
      );
    }
    if (!reviewingCapturesPaginatedData.ok) {
      console.error(
        "Failed to fetch reviewing captures:",
        reviewingCapturesPaginatedData.message,
      );
    }
    if (!crawlRequestsData.ok) {
      console.error(
        "Failed to fetch crawl requests:",
        crawlRequestsData.message,
      );
    }
    notFound();
  }

  // Group captures by status
  const capturesCount = captureCountsData.data;
  const capturesByStatus = capturesCount.reduce(
    (acc, capture) => {
      if (!acc[capture.status]) {
        acc[capture.status] = capture.count;
      }
      return acc;
    },
    {} as Record<CaptureStatus, number>,
  );
  const totalCaptures = Object.values(capturesByStatus).reduce(
    (a, b) => a + (b ?? 0),
    0,
  );
  // const approvedCaptures = capturesByStatus[CaptureStatus.APPROVED] ?? 0;
  // const pendingCaptures = totalCaptures - approvedCaptures;
  const createdCaptures = capturesByStatus[CaptureStatus.CREATED] ?? 0;
  const processingCaptures = capturesByStatus[CaptureStatus.PROCESSING] ?? 0;
  // In review covers both stages: waiting for a reviewer, and waiting for
  // the final check after a reviewer approved.
  const reviewingCaptures =
    (capturesByStatus[CaptureStatus.REVIEWING] ?? 0) +
    (capturesByStatus[CaptureStatus.REVIEWED] ?? 0);

  // Get initial captures by status
  const initialCapturesByStatus = {
    [CaptureStatus.CREATED]: createdCapturesPaginatedData.data,
    [CaptureStatus.PROCESSING]: processingCapturesPaginatedData.data,
    [CaptureStatus.REVIEWING]: reviewingCapturesPaginatedData.data,
  };

  return (
    <main className="flex min-h-dvh w-full grow flex-col items-center justify-start bg-neutral-50 dark:bg-neutral-950">
      <div className="flex w-full max-w-screen-2xl flex-col gap-6 p-4 sm:p-6 lg:flex-row">
        <ProfileCard
          user={user}
          createdCaptures={createdCaptures}
          processingCaptures={processingCaptures}
          reviewingCaptures={reviewingCaptures}
        />

        {/* Main Content */}
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
              <p className="text-muted-foreground">
                Manage your captures and traces
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Link href="/capture/new" className="w-full sm:w-auto">
                <Button className="w-full sm:w-auto">
                  <Plus className="mr-2 size-4" /> New Capture
                </Button>
              </Link>
              <Link href="/candidates" className="w-full sm:w-auto">
                <Button className="w-full sm:w-auto">
                  <Search className="mr-2 size-4" /> Candidate Tasks
                </Button>
              </Link>
            </div>
          </div>

          <CrawlRequestList crawlRequests={crawlRequestsData.data} />

          {totalCaptures > 0 ? (
            <CaptureCardColumns
              userId={user.id}
              initialCapturesByStatus={initialCapturesByStatus}
            />
          ) : (
            <NoCapturesCard />
          )}
        </section>
      </div>
    </main>
  );
}
