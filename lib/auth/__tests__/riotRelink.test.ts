import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  telemetryOn: true,
  accounts: {} as Record<string, { userId: string; riotIGN: string | null }>,
  users: {} as Record<string, { name: string | null; discordId?: string }>,
  events: [] as Array<{ name: string; body: string; attributes: Record<string, unknown> }>,
  counted: 0,
  failLookup: false,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    account: {
      findUnique: async ({ where }: { where: { providerAccountId: string } }) => {
        if (state.failLookup) throw new Error("database unavailable");
        return state.accounts[where.providerAccountId] ?? null;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const user = state.users[where.id];
        if (!user) return null;
        return { name: user.name, Accounts: user.discordId ? [{ providerAccountId: user.discordId }] : [] };
      },
    },
  },
}));
vi.mock("@/lib/telemetry/api", () => ({
  emitEvent: (name: string, body: string, attributes: Record<string, unknown>) =>
    state.events.push({ name, body, attributes }),
  getMeter: () => ({ createCounter: () => ({ add: (value: number) => (state.counted += value) }) }),
}));
vi.mock("@/lib/telemetry/config", () => ({ telemetryConfigured: () => state.telemetryOn }));

const { reportRiotRelinkAttempt } = await import("../riotRelink");

describe("reportRiotRelinkAttempt", () => {
  beforeEach(() => {
    state.telemetryOn = true;
    state.failLookup = false;
    state.events.length = 0;
    state.counted = 0;
    state.accounts = { "puuid-1": { userId: "owner", riotIGN: "Main#NA1" } };
    state.users = {
      owner: { name: "Owner Name", discordId: "111" },
      alt: { name: "Alt\nName", discordId: "222" },
    };
  });

  it("reports a Riot account linked to someone else, with both users", async () => {
    expect(await reportRiotRelinkAttempt("puuid-1", "alt")).toBe(true);
    expect(state.events).toHaveLength(1);
    const [event] = state.events;
    expect(event.name).toBe("riot_relink_attempt");
    expect(event.attributes).toEqual({
      "discord.user.id": "222",
      "vdc.riot_link.user_id": "alt",
      "vdc.riot_link.discord_name": "AltName",
      "vdc.riot_link.puuid": "puuid-1",
      "vdc.riot_link.riot_name": "Main#NA1",
      "vdc.riot_link.owner_user_id": "owner",
      "vdc.riot_link.owner_discord_id": "111",
      "vdc.riot_link.owner_discord_name": "Owner Name",
    });
    expect(event.body).toBe(
      "Riot account Main#NA1 (PUUID puuid-1) is linked to Owner Name (Discord 111, user owner); " +
        "AltName (Discord 222, user alt) tried to link it",
    );
    expect(state.counted).toBe(1);
  });

  it("ignores a new Riot account and relinking your own", async () => {
    expect(await reportRiotRelinkAttempt("puuid-new", "alt")).toBe(false);
    expect(await reportRiotRelinkAttempt("puuid-1", "owner")).toBe(false);
    expect(state.events).toHaveLength(0);
    expect(state.counted).toBe(0);
  });

  it("fills in what it can't find", async () => {
    state.users = { owner: { name: null } };
    await reportRiotRelinkAttempt("puuid-1", "ghost");
    expect(state.events[0].attributes).toMatchObject({
      "discord.user.id": "unknown",
      "vdc.riot_link.discord_name": "unknown",
      "vdc.riot_link.owner_discord_id": "unknown",
      "vdc.riot_link.owner_discord_name": "unknown",
    });
  });

  it("writes to the console when telemetry is off", async () => {
    state.telemetryOn = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await reportRiotRelinkAttempt("puuid-1", "alt")).toBe(true);
    expect(state.events).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[auth] Riot account Main#NA1 (PUUID puuid-1) is linked to Owner Name"));
    warn.mockRestore();
  });

  it("never throws, so linking doesn't depend on it", async () => {
    state.failLookup = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(reportRiotRelinkAttempt("puuid-1", "alt")).resolves.toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
