import { SpanKind, type Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";
import { rayIdFrom } from "./cloudflare";
import { requestMethod, requestTarget, responseStatus } from "./httpAttributes";
import { redactQuery, redactSecrets } from "./redact";
import { fallbackRoute } from "./routes";

export type RequestAttributes = {
  "http.request.method": string;
  "http.route": string;
  "http.response.status_code": number;
};

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"]);

function mayHoldSecret(value: string): boolean {
  return value.includes("?") || value.includes("/webhooks/") || value.includes("/interactions/");
}

/**
 * Next 16 handles a request that proxy.ts lets through in two passes, each
 * with its own SERVER span: a proxy pass, which ends marked `next.bubble`,
 * then a render pass, which carries the route and the response status. The
 * render pass's parent is the proxy pass, read back from a traceparent Next
 * copies onto the request, so it arrives as a remote parent.
 *
 * When proxy.ts runs apart from rendering (Next's middleware adapter, not
 * this custom server), the proxy's root span is a `Next.request` span instead,
 * and the render reports the request.
 */
function isProxyPass(span: ReadableSpan): boolean {
  if (span.attributes["next.span_type"] === "Next.request") return true;
  return span.attributes["next.bubble"] === true && span.attributes["http.route"] === undefined;
}

/**
 * - Redacts secrets from URL attributes on every span before export.
 * - Names request spans by route (`GET /player/[player]`). Requests Next gives
 *   no route are named by kind (`GET /_next/image`), and proxy passes
 *   `GET (proxy.ts)`, since the route isn't known until the render pass.
 * - Tags request spans with Cloudflare's Ray ID.
 * - Reports each request once to `recordRequest`, which feeds the
 *   request-duration histogram, whether or not its trace is kept. Proxy
 *   passes and SERVER spans nested in this process aren't counted.
 */
export class RequestSpanProcessor implements SpanProcessor {
  constructor(
    private readonly recordRequest: (seconds: number, attributes: RequestAttributes) => void,
  ) {}

  onStart(span: Span, parentContext: Context): void {
    if (span.kind !== SpanKind.SERVER) return;
    const target = span.attributes["http.target"];
    if (typeof target === "string") span.setAttribute("http.target", redactSecrets(target));
    const query = span.attributes["url.query"];
    if (typeof query === "string") span.setAttribute("url.query", redactQuery(query));
    const rayId = rayIdFrom(parentContext);
    if (rayId) span.setAttribute("cloudflare.ray_id", rayId);
  }

  onEnding(span: Span): void {
    for (const [key, value] of Object.entries(span.attributes)) {
      if (typeof value !== "string") continue;
      let redacted = value;
      if (key === "url.query") redacted = redactQuery(value);
      else if (mayHoldSecret(value)) redacted = redactSecrets(value);
      if (redacted !== value) span.setAttribute(key, redacted);
    }

    if (span.kind !== SpanKind.SERVER) return;
    const method = requestMethod(span.attributes);
    if (method === undefined) return;
    if (isProxyPass(span)) {
      span.updateName(`${method} (proxy.ts)`);
      return;
    }

    const route = span.attributes["http.route"];
    if (typeof route === "string") {
      if (!span.name.endsWith(` ${route}`)) {
        span.updateName(`${span.name.startsWith("RSC ") ? "RSC " : ""}${method} ${route}`);
      }
      return;
    }
    const kind = fallbackRoute(requestTarget(span.attributes));
    if (kind !== "(unmatched)" && span.name === method) span.updateName(`${method} ${kind}`);
  }

  onEnd(span: ReadableSpan): void {
    if (span.kind !== SpanKind.SERVER || isProxyPass(span)) return;
    if (span.parentSpanContext && !span.parentSpanContext.isRemote) return;

    const method = (requestMethod(span.attributes) ?? "").toUpperCase();
    const route = span.attributes["http.route"];
    const [seconds, nanos] = span.duration;

    this.recordRequest(seconds + nanos / 1e9, {
      "http.request.method": METHODS.has(method) ? method : "_OTHER",
      "http.route": typeof route === "string" ? route : fallbackRoute(requestTarget(span.attributes)),
      "http.response.status_code": responseStatus(span.attributes) ?? 0,
    });
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
