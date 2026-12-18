import { describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn() }),
}));
vi.mock("next-auth/providers/discord", () => ({ default: () => ({ id: "discord" }) }));
vi.mock("../adapter", () => ({ CustomPrismaAdapter: {} }));
vi.mock("../riotRelink", () => ({ reportRiotRelinkAttempt: vi.fn() }));
vi.mock("../signInEvents", () => ({ onSignIn: vi.fn(), onLinkAccount: vi.fn() }));

const { RiotProvider } = await import("../auth");

describe("RiotProvider", () => {
  it("saves none of Riot's tokens on the Account row", () => {
    // Auth.js adds provider, type, providerAccountId and userId to whatever
    // account() returns, then passes that to the adapter's linkAccount.
    const saved = RiotProvider().account?.({
      access_token: "access",
      refresh_token: "refresh",
      id_token: "id",
      expires_at: 1,
      token_type: "bearer",
      scope: "openid cpid",
    });
    expect(saved).toEqual({});
  });
});
