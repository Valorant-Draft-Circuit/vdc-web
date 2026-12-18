import { clientIpFrom, isRateLimited } from "@/lib/common/rateLimit";
import { parseCspReports, readCappedBody, type CspViolation } from "@/lib/csp/report";
import { emitEvent, getMeter } from "@/lib/telemetry/api";
import type { Counter } from "@opentelemetry/api";

/**
 * Receives Content-Security-Policy violation reports from browsers (the
 * report-uri and report-to of the policy in next.config.ts) and records each
 * distinct violation as a `vdc.event=csp_violation` log record plus a count by directive.
 * Browsers ignore the response, so every outcome is an empty reply.
 */

const ACCEPTED_TYPES = new Set(["application/csp-report", "application/reports+json", "application/json"]);
const MAX_BODY_BYTES = 32 * 1024;
const WINDOW_MS = 60_000;
const PER_IP_LIMIT = 30;
const GLOBAL_LIMIT = 600;

let violationCounter: Counter | undefined;
function violations(): Counter {
  violationCounter ??= getMeter().createCounter("vdc.csp.violations", {
    unit: "{violation}",
    description: "Content-Security-Policy violations reported by browsers",
  });
  return violationCounter;
}

const reply = (status: number) => new Response(null, { status });

export async function POST(request: Request) {
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!ACCEPTED_TYPES.has(contentType)) return reply(415);

  // Per address first, so one noisy client can't use up the global budget
  if (isRateLimited(`csp-report:${clientIpFrom(request.headers)}`, PER_IP_LIMIT, WINDOW_MS)) return reply(429);
  if (isRateLimited("csp-report:all", GLOBAL_LIMIT, WINDOW_MS)) return reply(429);

  const body = await readCappedBody(request, MAX_BODY_BYTES);
  if (body === null) return reply(413);

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return reply(400);
  }

  // A page load often reports the same thing several times (one per font file, say). Identical lines
  // with the same timestamp are dropped by Loki, so each distinct violation is one record with a count.
  const distinct = new Map<string, { violation: CspViolation; count: number }>();
  for (const violation of parseCspReports(json)) {
    const key = JSON.stringify(violation);
    const seen = distinct.get(key);
    if (seen) seen.count += 1;
    else distinct.set(key, { violation, count: 1 });
  }

  for (const { violation, count } of distinct.values()) {
    const summary = `CSP ${violation.directive} (${violation.disposition}) blocked ${violation.blockedOrigin} on ${violation.page}`;
    emitEvent("csp_violation", count > 1 ? `${summary} (${count} times)` : summary, {
      "vdc.csp.directive": violation.directive,
      "vdc.csp.blocked_origin": violation.blockedOrigin,
      "vdc.csp.page": violation.page,
      "vdc.csp.disposition": violation.disposition,
      "vdc.csp.format": violation.format,
      ...(violation.source && { "vdc.csp.source": violation.source }),
      ...(count > 1 && { "vdc.csp.count": count }),
    });
    violations().add(count, { directive: violation.directive, disposition: violation.disposition });
  }
  return reply(204);
}
