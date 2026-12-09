import { rejectUnlessSearchAdmin } from "@/lib/auth/internalAuth";
import { runPlayerIndexSync } from "@/lib/meilisearch/syncSchedule";
import { NextRequest, NextResponse } from "next/server";

/**
 * Manual trigger for the same rebuild the daily schedule runs. Replies once
 * the work is queued; the search server finishes indexing in the background.
 */
export async function GET(request: NextRequest) {
  const rejection = await rejectUnlessSearchAdmin(request);
  if (rejection) return rejection;

  try {
    const result = await runPlayerIndexSync("manual");
    if (!result) {
      return NextResponse.json(
        { message: "A rebuild is already running", status: 409 },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { message: "Player documents queued", ...result, status: 202 },
      { status: 202 },
    );
  } catch (error) {
    console.error("[search] bulk player document update failed", error);
    return NextResponse.json(
      { message: "Failed to add player documents", status: 500 },
      { status: 500 },
    );
  }
}
