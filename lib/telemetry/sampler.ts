import {
  SpanKind,
  TraceFlags,
  isSpanContextValid,
  trace,
  type Attributes,
  type Context,
} from "@opentelemetry/api";
import {
  SamplingDecision,
  TraceIdRatioBasedSampler,
  type Sampler,
  type SamplingResult,
} from "@opentelemetry/sdk-trace";
import { requestTarget } from "./httpAttributes";
import { ENTRY_ATTRIBUTE, traceDecision } from "./routes";

const KEEP: SamplingResult = { decision: SamplingDecision.RECORD_AND_SAMPLED };
// Recorded so RequestSpanProcessor still counts the request, but never exported
const COUNT_ONLY: SamplingResult = { decision: SamplingDecision.RECORD };
const SKIP: SamplingResult = { decision: SamplingDecision.NOT_RECORD };

/**
 * Decides which traces are kept:
 * - spans inside the process follow their parent;
 * - a request (Next's SERVER span, which carries its target) is traced
 *   unless it's a static asset or health check (routes.ts); image optimizer
 *   requests keep `imageSampleRatio` of their traces. Every request is still
 *   recorded, so the request-duration histogram sees all of them. An incoming
 *   `traceparent` (Cloudflare, vdc-bot, anything a client sends, and Next's
 *   own render pass after proxy.ts) lends its trace ID but never switches
 *   tracing on or off;
 * - any other root span is kept only when it's an entry point marked by
 *   withSpan, so background Prisma and fetch calls don't each start a trace.
 */
export function createRequestSampler(options: { imageSampleRatio: number }): Sampler {
  const imageSampler = new TraceIdRatioBasedSampler(options.imageSampleRatio);

  return {
    shouldSample(
      context: Context,
      traceId: string,
      spanName: string,
      spanKind: SpanKind,
      attributes: Attributes,
    ): SamplingResult {
      const parent = trace.getSpanContext(context);
      const hasParent = parent !== undefined && isSpanContextValid(parent);
      if (hasParent && !parent.isRemote) {
        return (parent.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED ? KEEP : SKIP;
      }

      const target = requestTarget(attributes ?? {});
      if (spanKind === SpanKind.SERVER && target !== undefined) {
        switch (traceDecision(target)) {
          case "drop":
            return COUNT_ONLY;
          case "sample":
            return imageSampler.shouldSample(context, traceId).decision ===
              SamplingDecision.RECORD_AND_SAMPLED
              ? KEEP
              : COUNT_ONLY;
          default:
            return KEEP;
        }
      }

      return attributes?.[ENTRY_ATTRIBUTE] === true ? KEEP : SKIP;
    },
    toString: () => "RequestSampler",
  };
}
