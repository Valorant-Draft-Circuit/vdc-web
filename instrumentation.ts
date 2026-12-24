import { telemetryConfigured } from "./lib/telemetry/config";

/**
 * Runs once when the server starts, before any request. Starts telemetry when
 * an OTLP endpoint is configured. Creating the database client here and
 * parking it on globalThis means every bundle copy of lib/prisma.ts and
 * prisma/prismadb.js reuses this one client (and its one connection pool)
 * instead of each opening its own. It also starts the daily search index
 * rebuild.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Build workers load this file too; only a running server should start telemetry or schedule.
  const building = process.env.NEXT_PHASE === "phase-production-build";

  // Before the Prisma client exists, so its queries are traced
  if (!building && telemetryConfigured()) {
    try {
      const { startTelemetry } = await import("./lib/telemetry/node");
      await startTelemetry();
    } catch (error) {
      console.warn("[otel] telemetry failed to start; continuing without it", error);
    }
  }

  const { PrismaClient } = await import("@prisma/client");
  const scope = globalThis as unknown as { prisma?: InstanceType<typeof PrismaClient> };
  scope.prisma ??= new PrismaClient({ log: ["warn", "error"] });

  if (building) return;
  const { startPlayerIndexSchedule } = await import(
    "./lib/meilisearch/syncSchedule"
  );
  startPlayerIndexSchedule();
}