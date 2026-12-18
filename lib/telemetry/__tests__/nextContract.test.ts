import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

/*
 * What lib/telemetry relies on from Next's tracing internals, which aren't a
 * public API. If a Next upgrade fails here, run the site with telemetry against
 * the local observability stack and look at a request through proxy.ts in
 * Tempo, then update spanProcessor.ts / sampler.ts (and this test) to match.
 */
const require = createRequire(import.meta.url);
const source = (module: string) => readFileSync(require.resolve(module), "utf8");
const HINT = "Next changed its tracing; see the note at the top of nextContract.test.ts";

describe("Next's tracing, as lib/telemetry expects it", () => {
  it("has the span types spanProcessor.ts recognises", () => {
    const constants = require("next/dist/server/lib/trace/constants");
    expect(constants.BaseServerSpan?.handleRequest, HINT).toBe("BaseServer.handleRequest");
    expect(constants.MiddlewareSpan?.execute, HINT).toBe("Middleware.execute");
    expect(constants.NextSpan?.request, HINT).toBe("Next.request");
  });

  it("marks a proxy pass that hands the request on with next.bubble", () => {
    expect(source("next/dist/server/lib/trace/tracer"), HINT).toContain("'next.bubble'");
  });

  it("puts the HTTP attributes httpAttributes.ts reads on request spans", () => {
    const server = source("next/dist/server/base-server");
    const either = (older: string, current: string) =>
      server.includes(`'${older}'`) || server.includes(`'${current}'`);
    expect(either("http.method", "http.request.method"), HINT).toBe(true);
    expect(either("http.target", "url.path"), HINT).toBe(true);
    expect(either("http.status_code", "http.response.status_code"), HINT).toBe(true);
    expect(server, HINT).toContain("'http.route'");
  });
});
