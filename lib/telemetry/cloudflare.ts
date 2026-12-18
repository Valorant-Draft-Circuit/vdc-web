import {
  createContextKey,
  type Context,
  type TextMapGetter,
  type TextMapPropagator,
} from "@opentelemetry/api";

const RAY_ID_KEY = createContextKey("vdc.cloudflare.ray_id");

// 16 hex digits, then the data center code: 8f1c2a3b4c5d6e7f-IAD
const RAY_ID = /^[0-9a-f]{16}(?:-[A-Z]{3,4})?$/;

/**
 * Reads Cloudflare's `cf-ray` request header into the context Next extracts
 * for each request, so request spans can carry `cloudflare.ray_id` and be
 * matched with Cloudflare's own trace of the same request. Extract only: it
 * never adds a header to outgoing requests. The format check keeps requests
 * that reach the origin directly from writing arbitrary text into spans.
 */
export class CfRayPropagator implements TextMapPropagator {
  inject(): void {}

  extract(context: Context, carrier: unknown, getter: TextMapGetter): Context {
    const header = getter.get(carrier, "cf-ray");
    const rayId = Array.isArray(header) ? header[0] : header;
    return rayId && RAY_ID.test(rayId) ? context.setValue(RAY_ID_KEY, rayId) : context;
  }

  fields(): string[] {
    return [];
  }
}

export function rayIdFrom(context: Context): string | undefined {
  const value = context.getValue(RAY_ID_KEY);
  return typeof value === "string" ? value : undefined;
}
