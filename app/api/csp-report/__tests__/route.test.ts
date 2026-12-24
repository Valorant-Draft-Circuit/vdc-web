import { beforeEach, describe, expect, it, vi } from "vitest";

const telemetry = vi.hoisted(() => ({
  events: [] as Array<{ name: string; body: string; attributes: Record<string, unknown> }>,
  counts: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/telemetry/api", () => ({
  emitEvent: (name: string, body: string, attributes: Record<string, unknown>) =>
    telemetry.events.push({ name, body, attributes }),
  getMeter: () => ({
    createCounter: () => ({
      add: (value: number, attributes: Record<string, unknown>) =>
        telemetry.counts.push(value === 1 ? attributes : { ...attributes, value }),
    }),
  }),
}));

const { POST } = await import("../route");

let ipCounter = 0;
function report(body: unknown, contentType = "application/csp-report", ip = `198.51.100.${++ipCounter}`) {
  return new Request("http://localhost/api/csp-report", {
    method: "POST",
    headers: { "content-type": contentType, "cf-connecting-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const violation = {
  "csp-report": {
    "document-uri": "https://vdc.gg/players/42?tab=stats",
    "effective-directive": "img-src",
    "blocked-uri": "https://i.imgur.com/a.png",
    disposition: "report",
  },
};

describe("POST /api/csp-report", () => {
  beforeEach(() => {
    telemetry.events.length = 0;
    telemetry.counts.length = 0;
  });

  it("records a report-uri violation", async () => {
    const response = await POST(report(violation));
    expect(response.status).toBe(204);
    expect(telemetry.events).toEqual([
      {
        name: "csp_violation",
        body: "CSP img-src (report) blocked https://i.imgur.com on /players/42",
        attributes: {
          "vdc.csp.directive": "img-src",
          "vdc.csp.blocked_origin": "https://i.imgur.com",
          "vdc.csp.page": "/players/42",
          "vdc.csp.disposition": "report",
          "vdc.csp.format": "report-uri",
        },
      },
    ]);
    expect(telemetry.counts).toEqual([{ directive: "img-src", disposition: "report" }]);
  });

  it("records Reporting API batches", async () => {
    const batch = [
      {
        type: "csp-violation",
        url: "https://vdc.gg/",
        body: {
          documentURL: "https://vdc.gg/",
          effectiveDirective: "script-src-elem",
          blockedURL: "inline",
          sourceFile: "https://vdc.gg/_next/static/chunks/main.js",
          disposition: "report",
        },
      },
    ];
    const response = await POST(report(batch, "application/reports+json"));
    expect(response.status).toBe(204);
    expect(telemetry.events[0].attributes["vdc.csp.source"]).toBe("https://vdc.gg/_next/static/chunks/main.js");
  });

  it("records identical violations in one batch once, with a count", async () => {
    const font = (file: string) => ({
      type: "csp-violation",
      body: {
        documentURL: "https://vdc.gg/about",
        effectiveDirective: "font-src",
        blockedURL: `https://fonts.gstatic.com/s/roboto/${file}.woff2`,
        disposition: "report",
      },
    });
    const response = await POST(report([font("a"), font("b"), font("c")], "application/reports+json"));
    expect(response.status).toBe(204);
    expect(telemetry.events).toHaveLength(1);
    expect(telemetry.events[0].body).toBe("CSP font-src (report) blocked https://fonts.gstatic.com on /about (3 times)");
    expect(telemetry.events[0].attributes["vdc.csp.count"]).toBe(3);
    expect(telemetry.counts).toEqual([{ directive: "font-src", disposition: "report", value: 3 }]);
  });

  it("rejects other content types", async () => {
    expect((await POST(report(violation, "text/plain"))).status).toBe(415);
    expect(telemetry.events).toHaveLength(0);
  });

  it("rejects large bodies", async () => {
    expect((await POST(report("x".repeat(40_000)))).status).toBe(413);
  });

  it("rejects invalid JSON", async () => {
    expect((await POST(report("{"))).status).toBe(400);
  });

  it("accepts extension reports without recording them", async () => {
    const fromExtension = {
      "csp-report": { ...violation["csp-report"], "blocked-uri": "chrome-extension://abc/x.js" },
    };
    expect((await POST(report(fromExtension))).status).toBe(204);
    expect(telemetry.events).toHaveLength(0);
  });

  it("limits each address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) statuses.push((await POST(report(violation, undefined, "203.0.113.9"))).status);
    expect(statuses.filter((status) => status === 204)).toHaveLength(30);
    expect(statuses.at(-1)).toBe(429);
    expect(telemetry.events).toHaveLength(30);
  });
});
