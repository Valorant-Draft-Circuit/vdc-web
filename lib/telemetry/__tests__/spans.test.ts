import {
  ROOT_CONTEXT,
  SpanKind,
  TraceFlags,
  defaultTextMapGetter,
  trace,
  type Context,
} from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { CfRayPropagator } from "../cloudflare";
import { createRequestSampler } from "../sampler";
import { RequestSpanProcessor, type RequestAttributes } from "../spanProcessor";

function setup(imageSampleRatio = 0.1) {
  const exporter = new InMemorySpanExporter();
  const requests: Array<{ seconds: number; attributes: RequestAttributes }> = [];
  const provider = new TracerProvider({
    sampler: createRequestSampler({ imageSampleRatio }),
    spanProcessors: [
      new RequestSpanProcessor((seconds, attributes) => requests.push({ seconds, attributes })),
      new SimpleSpanProcessor({ exporter }),
    ],
  });
  const tracer = provider.getTracer("test");

  // What Next does for each request: a SERVER span named after the method
  const serverSpan = (target: string, parent: Context = ROOT_CONTEXT) =>
    tracer.startSpan(
      "GET",
      { kind: SpanKind.SERVER, attributes: { "http.method": "GET", "http.target": target } },
      parent,
    );
  // SimpleSpanProcessor hands spans to the exporter asynchronously
  const exported = async () => {
    await provider.forceFlush();
    return exporter.getFinishedSpans();
  };
  return { tracer, serverSpan, exported, requests };
}

const remoteParent = (traceFlags: TraceFlags) =>
  trace.setSpanContext(ROOT_CONTEXT, {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    traceFlags,
    isRemote: true,
  });

describe("request sampling", () => {
  it("drops static asset traces but still counts them", async () => {
    const { serverSpan, exported, requests } = setup();
    const span = serverSpan("/_next/static/a.js");
    span.setAttribute("http.status_code", 200);
    span.end();

    expect(await exported()).toHaveLength(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].attributes).toEqual({
      "http.request.method": "GET",
      "http.route": "/_next/static",
      "http.response.status_code": 200,
    });
  });

  it("keeps page requests", async () => {
    const { serverSpan, exported } = setup();
    serverSpan("/players/1").end();
    expect(await exported()).toHaveLength(1);
  });

  it("children follow their root", async () => {
    const { tracer, serverSpan, exported } = setup();
    const dropped = serverSpan("/_next/static/a.js");
    const orphan = tracer.startSpan("prisma:client:operation", {}, trace.setSpan(ROOT_CONTEXT, dropped));
    expect(orphan.isRecording()).toBe(false);

    const kept = serverSpan("/players/1");
    tracer.startSpan("prisma:client:operation", {}, trace.setSpan(ROOT_CONTEXT, kept)).end();
    kept.end();
    expect((await exported()).map((span) => span.name)).toEqual(["prisma:client:operation", "GET"]);
  });

  it("drops unmarked background roots and keeps entry roots", async () => {
    const { tracer, exported } = setup();
    tracer.startSpan("prisma:client:connect").end();
    expect(await exported()).toHaveLength(0);
    tracer.startSpan("search rebuild", { attributes: { "vdc.entry": true } }).end();
    expect(await exported()).toHaveLength(1);
  });

  it("a remote parent never switches tracing off", async () => {
    const { serverSpan, exported, requests } = setup();
    serverSpan("/players/1", remoteParent(TraceFlags.NONE)).end();
    expect(await exported()).toHaveLength(1);
    expect((await exported())[0].spanContext().traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(requests).toHaveLength(1);
  });

  it("a remote parent never switches tracing on for static assets", async () => {
    const { serverSpan, exported } = setup();
    serverSpan("/_next/static/a.js", remoteParent(TraceFlags.SAMPLED)).end();
    expect(await exported()).toHaveLength(0);
  });

  it("samples image requests by ratio", async () => {
    const none = setup(0);
    none.serverSpan("/_next/image?url=%2Fa.png&w=64&q=75").end();
    expect(await none.exported()).toHaveLength(0);
    expect(none.requests).toHaveLength(1);

    const all = setup(1);
    all.serverSpan("/_next/image?url=%2Fa.png&w=64&q=75").end();
    expect(await all.exported()).toHaveLength(1);
  });
});

describe("request spans", () => {
  // What Next 16 does for a request proxy.ts lets through (seen in real traces): a
  // proxy pass ends, marked next.bubble, then a render pass starts whose parent
  // is the proxy pass, read back from a traceparent Next copied onto the request.
  function proxyPass(setupResult: ReturnType<typeof setup>, target: string) {
    const pass = setupResult.serverSpan(target);
    setupResult.tracer
      .startSpan("middleware GET", { attributes: { "next.span_type": "Middleware.execute" } }, trace.setSpan(ROOT_CONTEXT, pass))
      .end();
    pass.setAttributes({ "next.bubble": true, "http.status_code": 200 });
    pass.end();
    return trace.setSpanContext(ROOT_CONTEXT, { ...pass.spanContext(), isRemote: true });
  }

  it("a request through proxy.ts counts once, under the render pass's route", async () => {
    const test = setup();
    const render = test.serverSpan("/players/42", proxyPass(test, "/players/42"));
    render.updateName("GET /players/[id]");
    render.setAttributes({ "http.route": "/players/[id]", "http.status_code": 404 });
    render.end();

    expect(test.requests.map((request) => request.attributes)).toEqual([
      { "http.request.method": "GET", "http.route": "/players/[id]", "http.response.status_code": 404 },
    ]);
    const spans = await test.exported();
    expect(spans.map((span) => span.name)).toEqual(["middleware GET", "GET (proxy.ts)", "GET /players/[id]"]);
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
  });

  it("a proxy.ts run apart from rendering (Next.request root) isn't counted", async () => {
    const test = setup();
    const pass = test.serverSpan("/players/42");
    pass.setAttribute("next.span_type", "Next.request");
    pass.end();

    expect(test.requests).toHaveLength(0);
    expect((await test.exported()).map((span) => span.name)).toEqual(["GET (proxy.ts)"]);
  });

  it("an untraced request through proxy.ts still counts once, under its route", async () => {
    const test = setup();
    const render = test.serverSpan("/api/internal/health", proxyPass(test, "/api/internal/health"));
    render.setAttributes({ "http.route": "/api/internal/health", "http.status_code": 200 });
    render.end();

    expect(await test.exported()).toHaveLength(0);
    expect(test.requests.map((request) => request.attributes["http.route"])).toEqual(["/api/internal/health"]);
  });

  it("names requests Next gives no route by their kind", async () => {
    const { serverSpan, exported } = setup(1);
    serverSpan("/_next/image?url=%2Fa.png&w=64&q=75").end();
    serverSpan("/no/route/here").end();
    expect((await exported()).map((span) => span.name)).toEqual(["GET /_next/image", "GET"]);
  });

  it("keeps RSC in the name", async () => {
    const { serverSpan, exported } = setup();
    const span = serverSpan("/players/42?_rsc=abc");
    span.updateName("RSC GET");
    span.setAttribute("http.route", "/players/[id]");
    span.end();
    expect((await exported())[0].name).toBe("RSC GET /players/[id]");
  });

  it("callback secrets never leave the process", async () => {
    const { serverSpan, exported } = setup();
    serverSpan("/api/auth/callback/discord?code=abc&state=xyz").end();
    expect((await exported())[0].attributes["http.target"]).toBe(
      "/api/auth/callback/discord?code=REDACTED&state=REDACTED",
    );
  });

  it("redacts URLs set on any span after it started", async () => {
    const { tracer, exported } = setup();
    const span = tracer.startSpan("GET www.googleapis.com", { attributes: { "vdc.entry": true } });
    span.setAttribute("url.full", "https://www.googleapis.com/youtube/v3/videos?part=id&key=AIzaX");
    span.end();
    expect((await exported())[0].attributes["url.full"]).toBe(
      "https://www.googleapis.com/youtube/v3/videos?part=id&key=REDACTED",
    );
  });

  it("buckets unknown methods", async () => {
    const { tracer, requests } = setup();
    tracer
      .startSpan("PROPFIND", {
        kind: SpanKind.SERVER,
        attributes: { "http.method": "PROPFIND", "http.target": "/x" },
      })
      .end();
    expect(requests[0].attributes["http.request.method"]).toBe("_OTHER");
    expect(requests[0].attributes["http.route"]).toBe("(unmatched)");
  });

  describe("with OpenTelemetry's current HTTP attribute names", () => {
    // Next uses http.method / http.target / http.status_code today; this is in case it switches
    const currentNames = (test: ReturnType<typeof setup>, path: string, query?: string) =>
      test.tracer.startSpan("GET", {
        kind: SpanKind.SERVER,
        attributes: { "http.request.method": "GET", "url.path": path, ...(query ? { "url.query": query } : {}) },
      });

    it("samples, names and counts requests", async () => {
      const test = setup(1);
      currentNames(test, "/_next/static/a.js").end();
      const page = currentNames(test, "/players/42");
      page.setAttributes({ "http.route": "/players/[id]", "http.response.status_code": 404 });
      page.end();
      currentNames(test, "/_next/image", "url=%2Fa.png&w=64&q=75").end();

      expect((await test.exported()).map((span) => span.name)).toEqual(["GET /players/[id]", "GET /_next/image"]);
      expect(test.requests.map((request) => request.attributes)).toEqual([
        { "http.request.method": "GET", "http.route": "/_next/static", "http.response.status_code": 0 },
        { "http.request.method": "GET", "http.route": "/players/[id]", "http.response.status_code": 404 },
        { "http.request.method": "GET", "http.route": "/_next/image", "http.response.status_code": 0 },
      ]);
    });

    it("redacts secrets from a query string stored without its ?", async () => {
      const test = setup();
      currentNames(test, "/api/auth/callback/discord", "code=abc&state=xyz").end();
      expect((await test.exported())[0].attributes["url.query"]).toBe("code=REDACTED&state=REDACTED");
    });
  });

  it("tags request spans with the Cloudflare Ray ID", async () => {
    const { serverSpan, exported } = setup();
    const propagator = new CfRayPropagator();
    const withRay = propagator.extract(
      ROOT_CONTEXT,
      { "cf-ray": "8f1c2a3b4c5d6e7f-IAD" },
      defaultTextMapGetter,
    );
    serverSpan("/players/1", withRay).end();
    expect((await exported())[0].attributes["cloudflare.ray_id"]).toBe("8f1c2a3b4c5d6e7f-IAD");

    const forged = propagator.extract(ROOT_CONTEXT, { "cf-ray": "<script>" }, defaultTextMapGetter);
    serverSpan("/players/1", forged).end();
    expect((await exported())[1].attributes["cloudflare.ray_id"]).toBeUndefined();
  });
});
