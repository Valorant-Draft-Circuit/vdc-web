import type { Counter } from "@opentelemetry/api";
import { sanitizeForLog } from "@/lib/common/log";
import { prisma } from "@/lib/prisma";
import { emitEvent, getMeter } from "@/lib/telemetry/api";
import { telemetryConfigured } from "@/lib/telemetry/config";

type VdcUser = { userId: string; discordId: string; discordName: string };

let attemptCounter: Counter | undefined;
function countAttempt(): void {
  attemptCounter ??= getMeter().createCounter("vdc.riot_link.relink_attempts", {
    description: "Attempts to link a Riot account that's already linked to another user",
  });
  attemptCounter.add(1);
}

async function describeUser(userId: string): Promise<VdcUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      name: true,
      Accounts: { where: { provider: "discord" }, select: { providerAccountId: true }, take: 1 },
    },
  });
  return {
    userId,
    discordId: user?.Accounts[0]?.providerAccountId ?? "unknown",
    discordName: sanitizeForLog(user?.name ?? "unknown"),
  };
}

const summary = (user: VdcUser) => `${user.discordName} (Discord ${user.discordId}, user ${user.userId})`;

/**
 * A Riot account can belong to only one VDC user, and Auth.js turns away an
 * attempt to link one that's already linked to someone else; the player just
 * lands back on the sign-in page. Those attempts are worth a look (banned
 * players, smurfs), so this records the Riot account, who tried and who has
 * it, as a `riot_relink_attempt` event that Grafana alerts on. Without
 * telemetry it goes to the console instead.
 *
 * It looks the PUUID up by itself, so it reports the attempt however Auth.js
 * then rejects it. Never throws: linking must not depend on it. Returns
 * whether it reported an attempt.
 */
export async function reportRiotRelinkAttempt(puuid: string, attemptingUserId: string): Promise<boolean> {
  try {
    const linked = await prisma.account.findUnique({
      where: { providerAccountId: puuid },
      select: { userId: true, riotIGN: true },
    });
    if (!linked || linked.userId === attemptingUserId) return false;

    const [attempt, owner] = await Promise.all([describeUser(attemptingUserId), describeUser(linked.userId)]);
    const riotName = sanitizeForLog(linked.riotIGN ?? "unknown");
    const riotPuuid = sanitizeForLog(puuid);
    const body =
      `Riot account ${riotName} (PUUID ${riotPuuid}) is linked to ${summary(owner)}; ` +
      `${summary(attempt)} tried to link it`;

    if (!telemetryConfigured()) {
      console.warn(`[auth] ${body}`);
      return true;
    }
    emitEvent("riot_relink_attempt", body, {
      "discord.user.id": attempt.discordId,
      "vdc.riot_link.user_id": attempt.userId,
      "vdc.riot_link.discord_name": attempt.discordName,
      "vdc.riot_link.puuid": riotPuuid,
      "vdc.riot_link.riot_name": riotName,
      "vdc.riot_link.owner_user_id": owner.userId,
      "vdc.riot_link.owner_discord_id": owner.discordId,
      "vdc.riot_link.owner_discord_name": owner.discordName,
    });
    countAttempt();
    return true;
  } catch (error) {
    console.error("[auth] couldn't check whether a Riot account is linked to someone else", error);
    return false;
  }
}
