import { describe, expect, it } from "vitest";
import { MAX_VIOLATIONS_PER_REQUEST, parseCspReports, readCappedBody } from "../report";

const reportUri = (report: Record<string, unknown>) => ({ "csp-report": report });

const reportingApi = (body: Record<string, unknown>, type = "csp-violation") => ({
  type,
  age: 10,
  url: "https://vdc.gg/players/42",
  user_agent: "Mozilla/5.0",
  body,
});

describe("parseCspReports: report-uri (application/csp-report)", () => {
  it("reads one violation", () => {
    const violations = parseCspReports(
      reportUri({
        "document-uri": "https://vdc.gg/api/auth/callback/discord?code=abc&state=xyz",
        "effective-directive": "script-src-elem",
        "violated-directive": "script-src-elem",
        "blocked-uri": "https://evil.example/x.js?token=secret",
        "source-file": "https://vdc.gg/_next/static/chunks/app.js?v=1",
        disposition: "report",
      }),
    );
    expect(violations).toEqual([
      {
        directive: "script-src-elem",
        blockedOrigin: "https://evil.example",
        page: "/api/auth/callback/discord",
        source: "https://vdc.gg/_next/static/chunks/app.js",
        disposition: "report",
        format: "report-uri",
      },
    ]);
  });

  it("falls back to the first word of violated-directive", () => {
    const [violation] = parseCspReports(
      reportUri({
        "document-uri": "https://vdc.gg/",
        "violated-directive": "img-src 'self' data:",
        "blocked-uri": "https://i.imgur.com/a.png",
      }),
    );
    expect(violation.directive).toBe("img-src");
    expect(violation.disposition).toBe("report");
    expect(violation.source).toBeUndefined();
  });
});

describe("parseCspReports: Reporting API (application/reports+json)", () => {
  it("keeps only csp-violation reports", () => {
    const violations = parseCspReports([
      reportingApi({
        documentURL: "https://vdc.gg/teams?tab=roster",
        effectiveDirective: "script-src-elem",
        blockedURL: "inline",
        disposition: "enforce",
      }),
      reportingApi({ id: "NavigatorGetUserMedia" }, "deprecation"),
    ]);
    expect(violations).toEqual([
      {
        directive: "script-src-elem",
        blockedOrigin: "inline",
        page: "/teams",
        disposition: "enforce",
        format: "reporting-api",
      },
    ]);
  });

  it("reduces data:, blob: and other schemes to the scheme", () => {
    const blocked = (blockedURL: string) =>
      parseCspReports([
        reportingApi({ documentURL: "https://vdc.gg/", effectiveDirective: "img-src", blockedURL }),
      ])[0]?.blockedOrigin;
    expect(blocked("data:image/png;base64,AAAA")).toBe("data");
    expect(blocked("blob:https://vdc.gg/0b6f-4c")).toBe("blob");
    expect(blocked("wss://vdc.gg/ws/veto")).toBe("wss://vdc.gg");
    expect(blocked("eval")).toBe("eval");
    expect(blocked("")).toBe("(none)");
  });
});

describe("parseCspReports: filtering", () => {
  it("drops browser extension reports", () => {
    for (const scheme of ["chrome-extension", "moz-extension", "safari-web-extension"]) {
      expect(
        parseCspReports(
          reportUri({
            "document-uri": "https://vdc.gg/",
            "effective-directive": "script-src-elem",
            "blocked-uri": `${scheme}://abcdef/inject.js`,
          }),
        ),
      ).toEqual([]);
      expect(
        parseCspReports([
          reportingApi({
            documentURL: "https://vdc.gg/",
            effectiveDirective: "style-src-attr",
            blockedURL: "inline",
            sourceFile: `${scheme}://abcdef/content.js`,
          }),
        ]),
      ).toEqual([]);
    }
  });

  it(`stops at ${MAX_VIOLATIONS_PER_REQUEST} violations`, () => {
    const many = Array.from({ length: 50 }, () =>
      reportingApi({ documentURL: "https://vdc.gg/", effectiveDirective: "img-src", blockedURL: "https://a.test/x" }),
    );
    expect(parseCspReports(many)).toHaveLength(MAX_VIOLATIONS_PER_REQUEST);
  });

  it("ignores anything that isn't a report", () => {
    for (const junk of [null, "text", 42, {}, { "csp-report": "x" }, [1, "a", null], [{ type: "csp-violation" }]]) {
      expect(parseCspReports(junk)).toEqual([]);
    }
  });

  it("never lets odd values through as directive or page", () => {
    const [violation] = parseCspReports(
      reportUri({
        "document-uri": `https://vdc.gg/${"a".repeat(500)}`,
        "effective-directive": "script-src\n<b>",
        "blocked-uri": "inline",
      }),
    );
    expect(violation.directive).toBe("unknown");
    expect(violation.page.length).toBeLessThanOrEqual(200);

    const [relative] = parseCspReports(
      reportUri({ "document-uri": "not a url", "effective-directive": "img-src", "blocked-uri": "inline" }),
    );
    expect(relative.page).toBe("(unknown)");
  });
});

describe("readCappedBody", () => {
  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/csp-report", { method: "POST", body, headers, duplex: "half" } as RequestInit);

  it("returns the body under the cap", async () => {
    expect(await readCappedBody(post('{"a":1}'), 100)).toBe('{"a":1}');
  });

  it("rejects a declared length over the cap without reading", async () => {
    expect(await readCappedBody(post("x", { "content-length": "1000" }), 100)).toBeNull();
  });

  it("rejects a streamed body that grows past the cap", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode("x".repeat(30)));
        controller.close();
      },
    });
    expect(await readCappedBody(post(stream), 100)).toBeNull();
  });
});
