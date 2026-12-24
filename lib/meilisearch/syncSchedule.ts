import "server-only";
import { meilisearchClient } from "@/lib/meilisearch/meilisearch";
import {
  syncPlayerIndex,
  type PlayerIndexSyncResult,
} from "@/lib/meilisearch/syncPlayerIndex";
import { markError, withSpan } from "@/lib/telemetry/api";

const DEFAULT_HOUR_UTC = 10;
const BOOT_DELAY_MS = 5 * 60 * 1000;
const TASK_WAIT_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Trigger = "deploy" | "daily" | "manual";

type SyncState = { running: boolean; scheduled: boolean };

// Instrumentation and route handlers are separate bundles with separate module
// state, so the guards live on globalThis to be shared by both.
const scope = globalThis as unknown as { playerIndexSync?: SyncState };
const state = (scope.playerIndexSync ??= { running: false, scheduled: false });

/** Returns null when a rebuild is already in progress. */
export async function runPlayerIndexSync(
  trigger: Trigger,
): Promise<PlayerIndexSyncResult | null> {
  if (state.running) return null;
  state.running = true;
  const startedAt = Date.now();
  try {
    const result = await syncPlayerIndex();
    console.log(
      `[search] ${trigger} rebuild queued: ${result.documents} documents, ` +
        `${result.removed} removed, ${Date.now() - startedAt} ms`,
    );
    return result;
  } finally {
    state.running = false;
  }
}

/**
 * Scheduled runs also wait for the search server so the outcome is logged.
 * Each run is one trace, with its database and search calls inside.
 */
async function runScheduled(trigger: Trigger) {
  await withSpan("search rebuild", { "vdc.search.trigger": trigger }, async () => {
    try {
      const result = await runPlayerIndexSync(trigger);
      if (!result) return;
      for (const taskUid of result.taskUids) {
        await meilisearchClient.waitForTaskCompletion(taskUid, TASK_WAIT_MS);
      }
      console.log(`[search] ${trigger} rebuild finished`);
    } catch (error) {
      console.error(`[search] ${trigger} rebuild failed`, error);
      markError(error);
    }
  });
}

/**
 * SEARCH_SYNC_HOUR_UTC: an hour from 0 to 23, or "off".
 * Defaults to 10 in production and off everywhere else.
 */
function scheduledHourUtc(): number | null {
  const raw = process.env.SEARCH_SYNC_HOUR_UTC?.trim().toLowerCase();
  if (!raw) {
    return process.env.NODE_ENV === "production" ? DEFAULT_HOUR_UTC : null;
  }
  if (raw === "off") return null;
  const hour = Number(raw);
  if (Number.isInteger(hour) && hour >= 0 && hour <= 23) return hour;
  console.warn(
    `[search] SEARCH_SYNC_HOUR_UTC must be 0-23 or "off"; using ${DEFAULT_HOUR_UTC}`,
  );
  return DEFAULT_HOUR_UTC;
}

/** At least a minute out, so a timer that fires slightly early never repeats the same day. */
function msUntilNext(hourUtc: number, now = new Date()): number {
  const next = new Date(now);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (next.getTime() - now.getTime() < 60_000) {
    next.setTime(next.getTime() + DAY_MS);
  }
  return next.getTime() - now.getTime();
}

function scheduleDaily(hourUtc: number) {
  setTimeout(async () => {
    await runScheduled("daily");
    scheduleDaily(hourUtc);
  }, msUntilNext(hourUtc)).unref();
}

/** Called once per server process from instrumentation.ts. */
export function startPlayerIndexSchedule() {
  if (state.scheduled) return;
  state.scheduled = true;

  const hourUtc = scheduledHourUtc();
  if (hourUtc === null) {
    console.log("[search] scheduled player index rebuild is off");
    return;
  }

  // A run shortly after start picks up any change to the document format
  // that shipped with this deploy.
  setTimeout(() => void runScheduled("deploy"), BOOT_DELAY_MS).unref();
  scheduleDaily(hourUtc);
  console.log(
    `[search] player index rebuild scheduled daily at ${String(hourUtc).padStart(2, "0")}:00 UTC`,
  );
}
