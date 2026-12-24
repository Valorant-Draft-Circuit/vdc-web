import "server-only";
import { Meilisearch, Index } from "meilisearch";

function createClient(): Meilisearch {
  const host =
    process.env.MEILISEARCH_URL ?? process.env.NEXT_PUBLIC_MEILISEARCH_URL;
  const apiKey = getMeilisearchKey();

  if (!host) {
    throw new Error("MEILISEARCH_URL is not defined");
  }
  return new Meilisearch({ host, apiKey });
}

/** The legacy NEXT_PUBLIC_ name is read only as a deploy-time fallback; this module is server-only. */
export function getMeilisearchKey(): string | undefined {
  return (
    process.env.MEILISEARCH_MASTER_KEY ??
    process.env.NEXT_PUBLIC_MEILISEARCH_MASTER_KEY
  );
}

let client: Meilisearch | null = null;

function getClient(): Meilisearch {
  if (!client) client = createClient();
  return client;
}

export const meilisearchClient = {
  getIndex(index: string): Index {
    return getClient().index(index);
  },

  /** Player documents have both `id` and `discordId`, so Meilisearch can't infer the primary key. */
  createIndex(index: string) {
    return getClient().createIndex(index, { primaryKey: "id" });
  },

  async waitForTaskCompletion(taskUid: number, timeout = 5_000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const task = await getClient().tasks.getTask(taskUid);
      if (task.status === "succeeded") return task;
      if (task.status === "failed")
        throw new Error(task.error?.message || "Task failed");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Task timed out");
  },
};
