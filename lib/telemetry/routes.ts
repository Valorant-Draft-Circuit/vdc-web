import { redactSecrets } from "./redact";

/** Marks a span started by withSpan as a trace root worth keeping (see sampler.ts). */
export const ENTRY_ATTRIBUTE = "vdc.entry";

/** drop: count the request but keep no trace; sample: keep some traces; keep: keep the trace. */
export type TraceDecision = "drop" | "sample" | "keep";

// The same file types proxy.ts skips
const STATIC_FILE = /\.(?:svg|png|jpe?g|gif|webp|ico|woff2?)$/i;
const DROPPED_PREFIXES = ["/_next/static/", "/_next/webpack-hmr"];
const DROPPED_PATHS = new Set(["/api/internal/health", "/favicon.ico", "/robots.txt"]);

function pathOf(target: string): string {
  const end = target.search(/[?#]/);
  return end === -1 ? target : target.slice(0, end);
}

/** Whether a request (Next's `http.target`: path plus query) gets a trace. */
export function traceDecision(target: string | undefined): TraceDecision {
  if (!target) return "keep";
  const path = pathOf(target);
  if (path.startsWith("/_next/image")) return "sample";
  if (DROPPED_PREFIXES.some((prefix) => path.startsWith(prefix))) return "drop";
  if (DROPPED_PATHS.has(path)) return "drop";
  if (!path.startsWith("/api/") && STATIC_FILE.test(path)) return "drop";
  return "keep";
}

/** A low-cardinality route for a request Next didn't match to a route. */
export function fallbackRoute(target: string | undefined): string {
  if (!target) return "(unmatched)";
  const path = pathOf(target);
  if (path.startsWith("/_next/static/")) return "/_next/static";
  if (path.startsWith("/_next/image")) return "/_next/image";
  if (STATIC_FILE.test(path) || path === "/robots.txt") return "(static file)";
  return "(unmatched)";
}

/**
 * `GET discord.com /guilds/:id` instead of a bare `GET`, so traces and span
 * metrics show which call was slow. Only Discord and our own hosts get their
 * path, with IDs turned into `:id`; other hosts' paths can hold player names,
 * so they get just the host. Same rules as vdc-bot's requestSpanName.
 */
export function clientSpanName(method: string, url: URL, ownHosts: ReadonlySet<string>): string {
  const isDiscord = url.hostname === "discord.com";
  const isOwn =
    url.hostname === "vdc.gg" || url.hostname.endsWith(".vdc.gg") || ownHosts.has(url.hostname);
  if (!isDiscord && !isOwn) return `${method} ${url.host}`;

  const redacted = redactSecrets(url.pathname);
  const path = isDiscord ? redacted.replace(/^\/api\/v\d+(?=\/)/, "") : redacted;
  const route = path
    .split("/")
    .map((segment) => {
      if (segment === "REDACTED") return ":token";
      return /^\d+$/.test(segment) || segment.length >= 20 ? ":id" : segment;
    })
    .join("/");
  return `${method} ${url.host} ${route}`;
}
