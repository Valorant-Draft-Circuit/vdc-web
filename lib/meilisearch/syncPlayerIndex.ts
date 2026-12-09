import "server-only";
import { LeagueStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { determineTier } from "@/lib/common/tier";
import { meilisearchClient } from "@/lib/meilisearch/meilisearch";

const INDEX = "players";
const ID_PAGE_SIZE = 1_000;

export type PlayerIndexSyncResult = {
  documents: number;
  removed: number;
  /** Search tasks queued by this run, in the order they will be processed. */
  taskUids: number[];
};

/**
 * Rewrites every player document from the database and removes documents
 * whose user no longer exists. Documents are replaced whole, so fields that
 * are no longer written (such as MMR) disappear on the next run.
 */
export async function syncPlayerIndex(): Promise<PlayerIndexSyncResult> {
  const index = meilisearchClient.getIndex(INDEX);
  const players = await getPlayerDocuments();
  const taskUids: number[] = [];

  const added = await index.addDocuments(players);
  taskUids.push(added.taskUid);

  const current = new Set(players.map((player) => player.id));
  const stale = (await getIndexedIds()).filter((id) => !current.has(id));
  if (stale.length > 0) {
    const deleted = await index.deleteDocuments(stale);
    taskUids.push(deleted.taskUid);
  }

  return { documents: players.length, removed: stale.length, taskUids };
}

async function getIndexedIds(): Promise<string[]> {
  const index = meilisearchClient.getIndex(INDEX);
  const ids: string[] = [];
  for (let offset = 0; ; offset += ID_PAGE_SIZE) {
    const page = await index.getDocuments<{ id: string }>({
      fields: ["id"],
      limit: ID_PAGE_SIZE,
      offset,
    });
    for (const doc of page.results) ids.push(String(doc.id));
    if (page.results.length < ID_PAGE_SIZE) return ids;
  }
}

async function getPlayerDocuments() {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      image: true,
      banner: true,
      Accounts: {
        where: { provider: "discord" },
        select: {
          providerAccountId: true,
        },
      },
      Team: {
        select: {
          name: true,
          tier: true,
          Franchise: {
            select: {
              slug: true,
              Brand: {
                select: {
                  logo: true,
                },
              },
            },
          },
        },
      },
      PrimaryRiotAccount: {
        select: {
          riotIGN: true,
          MMR: {
            select: {
              mmrEffective: true,
            },
          },
        },
      },
      Status: {
        where: {
          AND: [
            { leagueStatus: { not: LeagueStatus.UNREGISTERED } },
            { leagueStatus: { not: LeagueStatus.RETIRED } },
            { leagueStatus: { not: LeagueStatus.PENDING } },
          ],
        },
        select: {
          leagueStatus: true,
        },
      },
    },
  });

  return await Promise.all(
    users.map(async (user) => {
      const isFreeAgent = user.PrimaryRiotAccount?.MMR && !user.Team;
      const isUnregistered =
        user.Status?.leagueStatus === LeagueStatus.UNREGISTERED;
      const mmr = user.PrimaryRiotAccount?.MMR?.mmrEffective ?? null;

      if (isFreeAgent) {
        return {
          id: user.id,
          banner: user?.banner,
          discordId: user.Accounts[0]?.providerAccountId || null,
          discordName: user.name,
          riotIGN: user.PrimaryRiotAccount?.riotIGN || null,
          tier: await determineTier(mmr),
          leagueStatus: user.Status?.leagueStatus || null,
          image: user.image,
        };
      } else if (isUnregistered) {
        return {
          id: user.id,
          banner: user?.banner,
          discordId: user.Accounts[0]?.providerAccountId || null,
          discordName: user.name,
          riotIGN: user.PrimaryRiotAccount?.riotIGN || null,
          leagueStatus: user.Status?.leagueStatus || null,
          image: user.image,
        };
      }
      return {
        id: user.id,
        banner: user?.banner,
        discordId: user.Accounts[0]?.providerAccountId || null,
        discordName: user.name,
        riotIGN: user.PrimaryRiotAccount?.riotIGN || null,
        tier: user?.Team?.tier
          ? user?.Team?.tier
          : (await determineTier(mmr)) || null,
        teamName: user.Team?.name || null,
        franchiseSlug: user.Team?.Franchise.slug || null,
        franchiseLogo: user.Team?.Franchise?.Brand?.logo || null,
        leagueStatus: user.Status?.leagueStatus || null,
        image: user.image || null,
      };
    }),
  );
}
