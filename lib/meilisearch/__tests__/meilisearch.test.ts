import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("meilisearchClient.createIndex", () => {
  let server: Server;
  const requests: Array<{ url?: string; body: unknown }> = [];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push({ url: `${req.method} ${req.url}`, body: JSON.parse(body) });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ taskUid: 1, indexUid: "players", status: "enqueued", type: "indexCreation" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("MEILISEARCH_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv("MEILISEARCH_MASTER_KEY", "test");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    server.close();
  });

  it("sets the primary key, which Meilisearch can't infer for players", async () => {
    const { meilisearchClient } = await import("../meilisearch");
    await meilisearchClient.createIndex("players");
    expect(requests).toEqual([{ url: "POST /indexes", body: { uid: "players", primaryKey: "id" } }]);
  });
});
