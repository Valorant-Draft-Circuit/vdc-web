import { describe, expect, it } from "vitest";
import { clientSpanName, fallbackRoute, traceDecision } from "../routes";

describe("traceDecision", () => {
  it.each([
    ["/_next/static/chunks/main.js", "drop"],
    ["/favicon.ico", "drop"],
    ["/robots.txt", "drop"],
    ["/logos/team.png", "drop"],
    ["/fonts/inter.woff2", "drop"],
    ["/api/internal/health", "drop"],
    ["/_next/webpack-hmr?id=1", "drop"],
    ["/_next/image?url=%2Fa.png&w=64&q=75", "sample"],
    ["/players/123", "keep"],
    ["/", "keep"],
    ["/api/csp-report", "keep"],
    ["/api/teams/logo.png", "keep"],
    [undefined, "keep"],
  ] as const)("%s -> %s", (target, decision) => {
    expect(traceDecision(target)).toBe(decision);
  });
});

describe("fallbackRoute", () => {
  it("groups requests that never matched a route", () => {
    expect(fallbackRoute("/_next/static/x.js")).toBe("/_next/static");
    expect(fallbackRoute("/_next/image?url=a")).toBe("/_next/image");
    expect(fallbackRoute("/logo.svg")).toBe("(static file)");
    expect(fallbackRoute("/does/not/exist")).toBe("(unmatched)");
    expect(fallbackRoute(undefined)).toBe("(unmatched)");
  });
});

describe("clientSpanName", () => {
  const none = new Set<string>();

  it("templates Discord paths", () => {
    const url = new URL(
      "https://discord.com/api/v10/guilds/123456789012345678/members/987654321098765432",
    );
    expect(clientSpanName("GET", url, none)).toBe("GET discord.com /guilds/:id/members/:id");
  });

  it("templates our own hosts", () => {
    expect(
      clientSpanName("POST", new URL("http://meili:7700/indexes/players/search"), new Set(["meili"])),
    ).toBe("POST meili:7700 /indexes/players/search");
    expect(clientSpanName("GET", new URL("https://numbers.vdc.gg/players/42"), none)).toBe(
      "GET numbers.vdc.gg /players/:id",
    );
    // Only Discord's /api/vN prefix is dropped
    expect(clientSpanName("GET", new URL("https://vdc.gg/api/v1/players/42"), none)).toBe(
      "GET vdc.gg /api/v1/players/:id",
    );
  });

  it("names other hosts by host only", () => {
    expect(
      clientSpanName("GET", new URL("https://www.googleapis.com/youtube/v3/videos?key=x"), none),
    ).toBe("GET www.googleapis.com");
  });

  it("turns redacted path tokens into :token", () => {
    expect(
      clientSpanName("POST", new URL("https://discord.com/api/v10/webhooks/123/tok_en"), none),
    ).toBe("POST discord.com /webhooks/:id/:token");
  });
});
