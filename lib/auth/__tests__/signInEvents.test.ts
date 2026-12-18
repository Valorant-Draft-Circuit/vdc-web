import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { op: string; args: unknown };

const state = vi.hoisted(() => ({
  calls: [] as Call[],
  fail: new Set<string>(),
  existingUser: { image: "old-avatar", banner: null } as { image: string | null; banner: string | null } | null,
}));

function record(op: string) {
  return async (args: unknown) => {
    state.calls.push({ op, args });
    if (state.fail.has(op)) throw new Error(`${op} failed`);
    if (op === "user.findUnique") return state.existingUser;
    return { count: 1 };
  };
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    status: { create: record("status.create") },
    account: { updateMany: record("account.updateMany") },
    user: {
      findUnique: record("user.findUnique"),
      update: record("user.update"),
      updateMany: record("user.updateMany"),
    },
  },
}));
vi.mock("@/lib/meilisearch/updatePlayerDocument", () => ({
  updatePlayerDocument: record("search.update"),
}));
vi.mock("@/lib/common/discord", () => ({
  DISCORD_GUILD_ID: "guild",
  fetchGuildMember: async () => null,
  getGuildMediaSource: () => null,
  getMediaSource: (hash: string | null, kind: string, id: string) => (hash ? `${kind}:${id}:${hash}` : null),
}));

const { onLinkAccount, onSignIn } = await import("../signInEvents");

const riotAccount = {
  provider: "riot",
  type: "oidc" as const,
  providerAccountId: "puuid-1",
  access_token: "riot-access",
  refresh_token: "riot-refresh",
};
const discordAccount = {
  provider: "discord",
  type: "oidc" as const,
  providerAccountId: "discord-1",
  access_token: "discord-access",
};

function respond(responses: Record<string, { status: number; body?: unknown }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const match = Object.entries(responses).find(([part]) => url.includes(part));
      if (!match) throw new Error(`unexpected fetch ${url}`);
      const [, { status, body }] = match;
      return new Response(JSON.stringify(body ?? {}), { status });
    }),
  );
}

const ops = () => state.calls.map((call) => call.op);
const argsOf = (op: string) => state.calls.filter((call) => call.op === op).map((call) => call.args);

describe("sign-in events", () => {
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    state.calls = [];
    state.fail.clear();
    state.existingUser = { image: "old-avatar", banner: null };
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    errors.mockRestore();
  });

  it("sets up a new Discord player and updates search last", async () => {
    respond({ "discord.com/api/v10/users/@me": { status: 200, body: { id: "discord-1", avatar: "abc", banner: null } } });
    await onSignIn({ user: { id: "user-1" }, account: discordAccount, isNewUser: true });
    expect(ops()).toEqual(["status.create", "user.findUnique", "user.update", "search.update"]);
    expect(argsOf("user.update")[0]).toEqual({ where: { id: "user-1" }, data: { image: "avatar:discord-1:abc" } });
    expect(errors).not.toHaveBeenCalled();
  });

  it("still signs in when Discord's profile call fails", async () => {
    respond({ "discord.com/api/v10/users/@me": { status: 401 } });
    await expect(onSignIn({ user: { id: "user-1" }, account: discordAccount })).resolves.toBeUndefined();
    expect(ops()).toEqual(["search.update"]);
    expect(String(errors.mock.calls[0][0])).toContain("Discord avatar");
  });

  it("still signs in when the status row or search update fails", async () => {
    respond({ "discord.com/api/v10/users/@me": { status: 200, body: { id: "discord-1", avatar: null } } });
    state.fail.add("status.create");
    state.fail.add("search.update");
    await expect(
      onSignIn({ user: { id: "user-1" }, account: discordAccount, isNewUser: true }),
    ).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("refreshes the Riot ID and tokens on the player's own row and sets a primary", async () => {
    respond({ "accounts/me": { status: 200, body: { puuid: "puuid-1", gameName: "New Name", tagLine: "NA1" } } });
    await onSignIn({ user: { id: "user-1" }, account: riotAccount });
    expect(argsOf("account.updateMany")).toEqual([
      {
        where: { provider: "riot", providerAccountId: "puuid-1", userId: "user-1" },
        data: { riotIGN: "New Name#NA1", access_token: "riot-access", refresh_token: "riot-refresh" },
      },
    ]);
    expect(argsOf("user.updateMany")).toEqual([
      { where: { id: "user-1", primaryRiotAccountID: null }, data: { primaryRiotAccountID: "puuid-1" } },
    ]);
    expect(ops().at(-1)).toBe("search.update");
  });

  it("keeps the link and sets a primary when Riot's second call fails", async () => {
    respond({ "accounts/me": { status: 503 } });
    await expect(onSignIn({ user: { id: "user-1" }, account: riotAccount })).resolves.toBeUndefined();
    expect(argsOf("account.updateMany")).toEqual([]);
    expect(ops()).toEqual(["user.updateMany", "search.update"]);
    expect(String(errors.mock.calls[0][0])).toContain("Riot ID");
  });

  it("ignores a Riot answer for a different account", async () => {
    respond({ "accounts/me": { status: 200, body: { puuid: "someone-else", gameName: "X", tagLine: "1" } } });
    await onSignIn({ user: { id: "user-1" }, account: riotAccount });
    expect(argsOf("account.updateMany")).toEqual([]);
  });

  it("saves the Riot ID from the first Riot call when an account is linked", async () => {
    await onLinkAccount({ user: { id: "user-1" }, account: riotAccount, profile: { name: "Player#NA1" } });
    expect(argsOf("account.updateMany")).toEqual([
      { where: { provider: "riot", providerAccountId: "puuid-1", userId: "user-1" }, data: { riotIGN: "Player#NA1" } },
    ]);
  });

  it("leaves Discord links and odd Riot names alone", async () => {
    await onLinkAccount({ user: { id: "user-1" }, account: discordAccount, profile: { name: "someone" } });
    await onLinkAccount({ user: { id: "user-1" }, account: riotAccount, profile: { name: "no-tag" } });
    expect(state.calls).toEqual([]);
  });

  it("doesn't throw when saving the linked Riot ID fails", async () => {
    state.fail.add("account.updateMany");
    await expect(
      onLinkAccount({ user: { id: "user-1" }, account: riotAccount, profile: { name: "Player#NA1" } }),
    ).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
  });
});
