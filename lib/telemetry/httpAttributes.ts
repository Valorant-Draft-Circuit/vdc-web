import type { Attributes } from "@opentelemetry/api";

/*
 * Next 16 puts OpenTelemetry's older HTTP attribute names on its request spans
 * (http.method, http.target, http.status_code). These read those or the
 * current names (http.request.method, url.path + url.query,
 * http.response.status_code), so a Next upgrade that switches doesn't break
 * sampling, span names or request counts.
 */

export function requestMethod(attributes: Attributes): string | undefined {
  const method = attributes["http.method"] ?? attributes["http.request.method"];
  return typeof method === "string" ? method : undefined;
}

/** The request's path and query string, as in http.target. */
export function requestTarget(attributes: Attributes): string | undefined {
  const target = attributes["http.target"];
  if (typeof target === "string") return target;
  const path = attributes["url.path"];
  if (typeof path !== "string") return undefined;
  const query = attributes["url.query"];
  if (typeof query !== "string" || query === "") return path;
  return query.startsWith("?") ? `${path}${query}` : `${path}?${query}`;
}

export function responseStatus(attributes: Attributes): number | undefined {
  const status = attributes["http.status_code"] ?? attributes["http.response.status_code"];
  if (typeof status === "number") return status;
  if (typeof status === "string" && /^\d{3}$/.test(status)) return Number(status);
  return undefined;
}
