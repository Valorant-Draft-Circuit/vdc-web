import type { Account, User } from "next-auth";
import { prisma } from "@/lib/prisma";
import { updatePlayerDocument } from "@/lib/meilisearch/updatePlayerDocument";
import {
  DISCORD_GUILD_ID,
  fetchGuildMember,
  getGuildMediaSource,
  getMediaSource,
} from "@/lib/common/discord";

/*
 * Auth.js runs these events before it hands the session cookie back, so
 * anything that throws here fails the whole sign-in or Riot link. Each task
 * is therefore logged and skipped on failure instead.
 */

const RIOT_ACCOUNT_ME = "https://americas.api.riotgames.com/riot/account/v1/accounts/me";

async function bestEffort(task: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    console.error(`[auth] ${task} failed; sign-in carries on`, error);
  }
}

/** events.signIn: every Discord sign-in and every Riot link, new or repeated. */
export async function onSignIn({
  user,
  account,
  isNewUser,
}: {
  user: User;
  account?: Account | null;
  isNewUser?: boolean;
}): Promise<void> {
  if (!user.id) return;
  const userId = user.id;

  if (isNewUser) {
    await bestEffort("creating the new player's status row", () =>
      prisma.status.create({
        data: { userID: userId, contractStatus: null, contractRemaining: null },
      }),
    );
  }
  if (account?.provider === "discord") {
    await bestEffort("updating the Discord avatar and banner", () =>
      syncDiscordMedia(account.access_token, userId),
    );
  }
  if (account?.provider === "riot") {
    const puuid = account.providerAccountId;
    // Linking an already-linked account again is how players update a
    // changed Riot ID, so this re-reads it from Riot each time.
    await bestEffort("refreshing the linked Riot ID", () =>
      refreshRiotAccount(account, userId),
    );
    // The first Riot account a player links becomes their primary one.
    await bestEffort("setting the primary Riot account", () =>
      prisma.user.updateMany({
        where: { id: userId, primaryRiotAccountID: null },
        data: { primaryRiotAccountID: puuid },
      }),
    );
  }
  // Last, so the search document has the new avatar or Riot ID.
  await bestEffort("updating the player search document", () =>
    updatePlayerDocument(userId),
  );
}

/**
 * events.linkAccount: a Riot account was just linked for the first time.
 * `profile` is what RiotProvider's profile() returned, so the Riot ID is
 * saved from that call even if the refresh in onSignIn fails.
 */
export async function onLinkAccount({
  user,
  account,
  profile,
}: {
  user: User;
  account: Account;
  profile: User;
}): Promise<void> {
  if (account.provider !== "riot" || !user.id) return;
  const riotName = profile.name;
  if (typeof riotName !== "string" || !riotName.includes("#")) return;
  await bestEffort("saving the linked Riot ID", () =>
    prisma.account.updateMany({
      where: { provider: "riot", providerAccountId: account.providerAccountId, userId: user.id },
      data: { riotIGN: riotName },
    }),
  );
}

async function refreshRiotAccount(account: Account, userId: string): Promise<void> {
  if (!account.access_token) return;
  const res = await fetch(RIOT_ACCOUNT_ME, {
    headers: { Authorization: `Bearer ${account.access_token}` },
  });
  if (!res.ok) throw new Error(`Riot accounts/me returned ${res.status}`);
  const { puuid, gameName, tagLine } = await res.json();
  if (puuid !== account.providerAccountId || !gameName || !tagLine) {
    throw new Error("Riot accounts/me didn't match the linked account");
  }
  // Only ever this player's own row; never another player's.
  await prisma.account.updateMany({
    where: { provider: "riot", providerAccountId: puuid, userId },
    data: {
      riotIGN: `${gameName}#${tagLine}`,
      access_token: account.access_token,
      refresh_token: account.refresh_token,
    },
  });
}

async function syncDiscordMedia(accessToken: string | undefined, userId: string): Promise<void> {
  if (!accessToken) return;
  const res = await fetch("https://discord.com/api/v10/users/@me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Discord users/@me returned ${res.status}`);
  const { avatar, id, banner } = await res.json();

  const member = await fetchGuildMember(id);
  const imageSrc =
    getGuildMediaSource(member?.avatar ?? null, "avatar", DISCORD_GUILD_ID, id) ??
    getMediaSource(avatar, "avatar", id);
  const bannerSrc =
    getGuildMediaSource(member?.banner ?? null, "banner", DISCORD_GUILD_ID, id) ??
    getMediaSource(banner, "banner", id);

  if (!imageSrc) return;

  const existingUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { image: true, banner: true },
  });
  if (!existingUser) {
    console.warn(`[auth] user ${userId} isn't in the database yet; skipping the image update`);
    return;
  }

  const dataToUpdate: Record<string, string | null> = {};
  if (existingUser.image !== imageSrc) dataToUpdate.image = imageSrc;
  if ((existingUser.banner ?? null) !== bannerSrc) dataToUpdate.banner = bannerSrc;
  if (Object.keys(dataToUpdate).length > 0) {
    await prisma.user.update({ where: { id: userId }, data: dataToUpdate });
  }
}
