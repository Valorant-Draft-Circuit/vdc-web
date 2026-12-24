import { redactSecrets } from "@/lib/telemetry/redact";

/**
 * Parses the Content-Security-Policy violation reports browsers send to
 * /api/csp-report, in either format:
 * - report-uri, `application/csp-report`: { "csp-report": { "document-uri", ... } }
 * - report-to (Reporting API), `application/reports+json`: [{ type: "csp-violation", body: { documentURL, ... } }]
 * Only coarse fields are kept: the directive, the blocked origin, the page
 * path (no query) and the script that triggered it. Reports caused by browser
 * extensions are dropped, since the site can't fix those.
 */

export type CspViolation = {
  directive: string;
  /** Origin of the blocked resource, or a keyword: inline, eval, data, blob, ... */
  blockedOrigin: string;
  /** Path of the page, without the query string */
  page: string;
  /** The script that caused it, without the query string */
  source?: string;
  disposition: "enforce" | "report";
  format: "report-uri" | "reporting-api";
};

export const MAX_VIOLATIONS_PER_REQUEST = 20;
const MAX_FIELD = 200;

const EXTENSION = /^(?:chrome|moz|safari-web|safari|ms-browser)-extension:/i;
const DIRECTIVE = /^[a-z-]{1,40}$/;
const KEYWORD = /^[a-z][a-z0-9-]{0,40}$/i;

type Raw = {
  documentUrl: unknown;
  directive: unknown;
  blocked: unknown;
  source: unknown;
  disposition: unknown;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function directiveOf(value: unknown): string {
  // old Chrome sends the whole directive in violated-directive: "img-src 'self' data:"
  const name = text(value).trim().split(" ")[0].toLowerCase();
  return DIRECTIVE.test(name) ? name : "unknown";
}

function blockedOriginOf(value: string): string {
  if (!value) return "(none)";
  try {
    const url = new URL(value);
    // blob:https://vdc.gg/... has an origin too, but "blob" is what's useful
    if (/^(?:https?|wss?):$/.test(url.protocol)) return url.origin;
    return url.protocol.replace(/:$/, "").toLowerCase(); // data, blob
  } catch {
    // inline, eval, wasm-eval, trusted-types-sink, self ...
    return KEYWORD.test(value) ? value.toLowerCase() : "(other)";
  }
}

function withoutQuery(value: string): { origin: string; path: string } | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return { origin: url.origin, path: redactSecrets(url.pathname).slice(0, MAX_FIELD) };
  } catch {
    return null;
  }
}

function toViolation(raw: Raw, format: CspViolation["format"]): CspViolation | null {
  const blocked = text(raw.blocked);
  const source = text(raw.source);
  if (EXTENSION.test(blocked) || EXTENSION.test(source)) return null;

  const page = withoutQuery(text(raw.documentUrl))?.path ?? "(unknown)";
  const sourceUrl = withoutQuery(source);
  return {
    directive: directiveOf(raw.directive),
    blockedOrigin: blockedOriginOf(blocked),
    page,
    ...(sourceUrl && { source: `${sourceUrl.origin}${sourceUrl.path}`.slice(0, MAX_FIELD) }),
    disposition: raw.disposition === "enforce" ? "enforce" : "report",
    format,
  };
}

function fromReportUri(report: Record<string, unknown>): Raw {
  return {
    documentUrl: report["document-uri"],
    directive: report["effective-directive"] ?? report["violated-directive"],
    blocked: report["blocked-uri"],
    source: report["source-file"],
    disposition: report.disposition,
  };
}

function fromReportingApi(body: Record<string, unknown>): Raw {
  return {
    documentUrl: body.documentURL,
    directive: body.effectiveDirective,
    blocked: body.blockedURL,
    source: body.sourceFile,
    disposition: body.disposition,
  };
}

/** Violations in a parsed JSON body, at most MAX_VIOLATIONS_PER_REQUEST; [] for anything else. */
export function parseCspReports(json: unknown): CspViolation[] {
  const violations: CspViolation[] = [];
  const add = (raw: Raw, format: CspViolation["format"]) => {
    // a report without a page URL isn't a real browser report
    if (typeof raw.documentUrl !== "string") return;
    const violation = toViolation(raw, format);
    if (violation) violations.push(violation);
  };

  if (isObject(json) && isObject(json["csp-report"])) {
    add(fromReportUri(json["csp-report"]), "report-uri");
  } else if (Array.isArray(json)) {
    for (const report of json) {
      if (violations.length >= MAX_VIOLATIONS_PER_REQUEST) break;
      if (isObject(report) && report.type === "csp-violation" && isObject(report.body)) {
        add(fromReportingApi(report.body), "reporting-api");
      }
    }
  }
  return violations.slice(0, MAX_VIOLATIONS_PER_REQUEST);
}

/** The request body as text, or null once it's larger than maxBytes. */
export async function readCappedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
