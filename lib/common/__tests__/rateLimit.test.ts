import { describe, expect, it } from "vitest";
import { clientIpFrom } from "../rateLimit";

describe("clientIpFrom", () => {
  it("uses the visitor's address, not the ingress server's", () => {
    const headers = new Headers({
      "do-connecting-ip": "198.51.100.7",
      "x-forwarded-for": "203.0.113.1",
    });
    expect(clientIpFrom(headers)).toBe("198.51.100.7");
  });

  it("ignores cf-connecting-ip, which App Platform doesn't set", () => {
    const headers = new Headers({
      "cf-connecting-ip": "192.0.2.9",
      "x-forwarded-for": "203.0.113.1",
    });
    expect(clientIpFrom(headers)).toBe("203.0.113.1");
  });

  it("uses the first forwarded address on hosts without do-connecting-ip", () => {
    expect(clientIpFrom(new Headers({ "x-forwarded-for": "198.51.100.7, 203.0.113.1" }))).toBe("198.51.100.7");
  });

  it("falls back to the socket address, then to unknown", () => {
    expect(clientIpFrom(new Headers(), "127.0.0.1")).toBe("127.0.0.1");
    expect(clientIpFrom(new Headers())).toBe("unknown");
  });
});
