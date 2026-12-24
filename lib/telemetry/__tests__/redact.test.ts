import { describe, expect, it } from "vitest";
import { redactQuery, redactSecrets } from "../redact";

describe("redactSecrets", () => {
  it("redacts OAuth callback code and state", () => {
    expect(redactSecrets("/api/auth/callback/discord?code=abc&state=xyz")).toBe(
      "/api/auth/callback/discord?code=REDACTED&state=REDACTED",
    );
  });

  it("redacts API keys and keeps the other parameters", () => {
    expect(
      redactSecrets("https://www.googleapis.com/youtube/v3/videos?part=snippet&key=AIzaX"),
    ).toBe("https://www.googleapis.com/youtube/v3/videos?part=snippet&key=REDACTED");
    expect(redactSecrets("https://m.test/x?meiliauth=s3cret&page=2")).toBe(
      "https://m.test/x?meiliauth=REDACTED&page=2",
    );
  });

  it("only matches whole parameter names", () => {
    expect(redactSecrets("/x?statusCode=500&page=2")).toBe("/x?statusCode=500&page=2");
    expect(redactSecrets("/x?api_key=abc")).toBe("/x?api_key=REDACTED");
  });

  it("ignores case", () => {
    expect(redactSecrets("/x?CODE=abc")).toBe("/x?CODE=REDACTED");
  });

  it("redacts Discord webhook and interaction tokens in paths", () => {
    expect(redactSecrets("https://discord.com/api/v10/webhooks/123/tok_en/messages")).toBe(
      "https://discord.com/api/v10/webhooks/123/REDACTED/messages",
    );
    expect(redactSecrets("/interactions/987/aW50ZXJhY3Rpb24/callback")).toBe(
      "/interactions/987/REDACTED/callback",
    );
  });

  it("redacts URLs inside free text", () => {
    expect(redactSecrets("fetch failed for https://x.test/cb?code=abc after 3 tries")).toBe(
      "fetch failed for https://x.test/cb?code=REDACTED after 3 tries",
    );
  });

  it("redacts a query string with or without its leading ?", () => {
    expect(redactQuery("code=abc&state=xyz&page=2")).toBe("code=REDACTED&state=REDACTED&page=2");
    expect(redactQuery("?key=abc")).toBe("?key=REDACTED");
    expect(redactQuery("keyword=kept")).toBe("keyword=kept");
  });

  it("leaves text without secrets alone", () => {
    expect(redactSecrets("[search] daily rebuild finished")).toBe("[search] daily rebuild finished");
  });
});
