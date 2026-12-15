// app/api/crawl-requests/[crawlRequestId]/steps/[step]/screenshot/route.ts
//
// Serves one step's screenshot from a trace kept on this machine. The trace
// page used to inline every screenshot as a base64 data URL in its HTML —
// a five-step phone run made a 7 MB page that took up to 30 s to render in
// dev (2026-12-04). Same access rule as getCrawlTrace: the request's owner
// or an admin.
import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth/auth";
import {
  findLocalTraceDir,
  findStepScreenshotPath,
} from "@/lib/crawl-trace-files";

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const STEP = /^\d{1,5}$/;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ crawlRequestId: string; step: string }> },
) {
  let session;
  try {
    session = await requireAuth();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { crawlRequestId, step } = await params;
  if (!OBJECT_ID.test(crawlRequestId) || !STEP.test(step)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const crawlRequest = await prisma.crawlRequest.findUnique({
    where: { id: crawlRequestId },
    select: { userId: true, traceDir: true },
  });
  if (!crawlRequest) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    crawlRequest.userId !== session.user.id &&
    session.user.role !== Role.ADMIN
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const traceDir = await findLocalTraceDir(
    crawlRequestId,
    crawlRequest.traceDir,
  );
  const file = traceDir ? findStepScreenshotPath(traceDir, Number(step)) : null;
  if (!file) {
    return NextResponse.json(
      { error: "No screenshot for this step" },
      { status: 404 },
    );
  }
  const bytes = await fs.promises.readFile(file);
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=3600",
    },
  });
}
