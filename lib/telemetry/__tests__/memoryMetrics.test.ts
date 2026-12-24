import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  directorySize,
  parseCgroupMemoryStat,
  parseThreadCount,
  readCgroupMemory,
  registerMemoryMetrics,
} from "../memoryMetrics";

const enoent = () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

function fakeFiles(files: Record<string, string>) {
  return (path: string) => (path in files ? Promise.resolve(files[path]) : enoent());
}

const V2 = {
  "/sys/fs/cgroup/memory.stat": "anon 104857600\nfile 52428800\nkernel 1048576\nshmem 0\n",
  "/sys/fs/cgroup/memory.current": "170000000\n",
  "/sys/fs/cgroup/memory.max": "2147483648\n",
  "/proc/self/status": "Name:\tnode\nThreads:\t11\nVmRSS:\t1 kB\n",
};

describe("parsers", () => {
  it("reads anon and file from cgroup v2 memory.stat", () => {
    expect(parseCgroupMemoryStat(V2["/sys/fs/cgroup/memory.stat"], "v2")).toEqual({
      anon: 104857600,
      file: 52428800,
    });
  });

  it("maps cgroup v1 rss and cache to anon and file", () => {
    expect(parseCgroupMemoryStat("cache 300\nrss 200\ntotal_rss 999\n", "v1")).toEqual({
      anon: 200,
      file: 300,
    });
  });

  it("returns null when a key is missing", () => {
    expect(parseCgroupMemoryStat("anon 1\n", "v2")).toBeNull();
  });

  it("reads the thread count", () => {
    expect(parseThreadCount(V2["/proc/self/status"])).toBe(11);
    expect(parseThreadCount("Name:\tnode\n")).toBeNull();
  });
});

describe("readCgroupMemory", () => {
  it("prefers cgroup v2, with usage and limit", async () => {
    expect(await readCgroupMemory(fakeFiles(V2))).toEqual({
      anon: 104857600,
      file: 52428800,
      usage: 170000000,
      limit: 2147483648,
    });
  });

  it("treats an unlimited v2 cgroup as having no limit", async () => {
    const memory = await readCgroupMemory(fakeFiles({ ...V2, "/sys/fs/cgroup/memory.max": "max\n" }));
    expect(memory?.limit).toBeUndefined();
  });

  it("falls back to cgroup v1", async () => {
    const memory = await readCgroupMemory(
      fakeFiles({
        "/sys/fs/cgroup/memory/memory.stat": "cache 300\nrss 200\n",
        "/sys/fs/cgroup/memory/memory.usage_in_bytes": "600\n",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
      }),
    );
    expect(memory).toEqual({ anon: 200, file: 300, usage: 600, limit: undefined });
  });

  it("returns null without cgroups (macOS, WSL)", async () => {
    expect(await readCgroupMemory(fakeFiles({}))).toBeNull();
  });
});

describe("directorySize", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("adds up files in nested folders", async () => {
    dir = await mkdtemp(join(tmpdir(), "vdc-images-"));
    await mkdir(join(dir, "a", "b"), { recursive: true });
    await writeFile(join(dir, "a", "one.webp"), "x".repeat(10));
    await writeFile(join(dir, "a", "b", "two.webp"), "x".repeat(20));
    expect(await directorySize(dir)).toEqual({ bytes: 30, files: 2 });
  });

  it("reports zero for a folder that doesn't exist yet", async () => {
    expect(await directorySize(join(tmpdir(), "vdc-does-not-exist-images"))).toEqual({
      bytes: 0,
      files: 0,
    });
  });
});

class TestReader extends MetricReader {
  protected onShutdown() {
    return Promise.resolve();
  }
  protected onForceFlush() {
    return Promise.resolve();
  }
}

async function collect(readFile: (path: string) => Promise<string>) {
  const reader = new TestReader();
  const provider = new MeterProvider({ readers: [reader] });
  const stop = registerMemoryMetrics(provider.getMeter("test"), {
    imageCacheDir: join(tmpdir(), "vdc-does-not-exist-images"),
    readFile,
  });
  await new Promise((resolve) => setTimeout(resolve, 20)); // first image-cache walk
  const { resourceMetrics } = await reader.collect();
  stop();
  await provider.shutdown();
  return new Map(
    resourceMetrics.scopeMetrics
      .flatMap((scope) => scope.metrics)
      .map((metric) => [metric.descriptor.name, metric.dataPoints[0]?.value as number]),
  );
}

describe("registerMemoryMetrics", () => {
  it("observes every memory gauge on Linux", async () => {
    const metrics = await collect(fakeFiles(V2));
    expect([...metrics.keys()].sort()).toEqual(
      [
        "container.memory.anon",
        "container.memory.file",
        "container.memory.limit",
        "container.memory.usage",
        "nodejs.memory.array_buffers",
        "nodejs.memory.external",
        "nodejs.memory.heap.limit",
        "nodejs.memory.heap.total",
        "nodejs.memory.heap.used",
        "process.memory.usage",
        "process.thread.count",
        "process.uptime",
        "vdc.image_cache.files",
        "vdc.image_cache.size",
      ].sort(),
    );
    expect(metrics.get("container.memory.anon")).toBe(104857600);
    expect(metrics.get("process.thread.count")).toBe(11);
    expect(metrics.get("process.memory.usage")).toBeGreaterThan(0);
    expect(metrics.get("nodejs.memory.heap.limit")).toBeGreaterThan(metrics.get("nodejs.memory.heap.used")!);
  });

  it("quietly skips cgroup and thread gauges where they can't be read", async () => {
    const metrics = await collect(fakeFiles({}));
    expect(metrics.has("container.memory.anon")).toBe(false);
    expect(metrics.has("process.thread.count")).toBe(false);
    expect(metrics.has("process.memory.usage")).toBe(true);
  });
});
