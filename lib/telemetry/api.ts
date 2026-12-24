import {
  SeverityNumber,
  SpanStatusCode,
  logs,
  metrics,
  trace,
  type Attributes,
  type Meter,
  type Span,
} from "@opentelemetry/api";
import { ENTRY_ATTRIBUTE } from "./routes";

/**
 * What app code uses to add its own telemetry. Only the OpenTelemetry API is
 * loaded here: when telemetry is off (no OTEL_EXPORTER_OTLP_ENDPOINT) every
 * call is a no-op.
 */
export const SCOPE = "vdc-web";

/**
 * Runs fn inside a span. Outside a request it starts a trace of its own (the
 * sampler keeps only roots marked like this), so background work such as the
 * search rebuild gets one trace with its Prisma and Meilisearch calls inside.
 * Keep `name` low-cardinality; IDs go in attributes.
 */
export function withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
  return trace
    .getTracer(SCOPE)
    .startActiveSpan(name, { attributes: { ...attributes, [ENTRY_ATTRIBUTE]: true } }, async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    });
}

/** Marks a span (default: the active one) as failed, for errors that are caught and logged. */
export function markError(error: unknown, span: Span | undefined = trace.getActiveSpan()): void {
  if (!span?.isRecording()) return;
  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
}

/**
 * Records a domain event as an INFO log record tagged `vdc.event=<name>`,
 * for searching in Grafana. It isn't written to the console.
 */
export function emitEvent(name: string, body: string, attributes: Attributes): void {
  logs.getLogger(SCOPE).emit({
    severityNumber: SeverityNumber.INFO,
    severityText: "INFO",
    body,
    attributes: { "vdc.event": name, ...attributes },
  });
}

export function getMeter(): Meter {
  return metrics.getMeter(SCOPE);
}
