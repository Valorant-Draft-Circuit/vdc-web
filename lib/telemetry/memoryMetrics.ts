import type { BatchObservableResult, Meter, Observable } from "@opentelemetry/api";
import { readFile as readFileFromDisk, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";

/**
 * Memory gauges for watching the Dec 2026 memory fix. How to read them:
 * a flat heap while RSS and cgroup `anon` climb means native fragmentation
 * (the image optimizer's sharp/glibc problem) is back; a climbing heap means
 * a JavaScript leak; only `file` climbing is page cache and harmless.
 * GC and event-loop metrics come from the runtime-node instrumentation.
 */

export type CgroupMemory = { anon: number; file: number; usage?: number; limit?: number };

type ReadFile = (path: string) => Promise<string>;

const CGROUP = {
  v2: {
    stat: "/sys/fs/cgroup/memory.stat",
    usage: "/sys/fs/cgroup/memory.current",
    limit: "/sys/fs/cgroup/memory.max",
  },
  v1: {
    stat: "/sys/fs/cgroup/memory/memory.stat",
    usage: "/sys/fs/cgroup/memory/memory.usage_in_bytes",
    limit: "/sys/fs/cgroup/memory/memory.limit_in_bytes",
  },
} as const;

// cgroup v1 reports "no limit" as a number near 2^63
const UNLIMITED = 2 ** 60;

const readText: ReadFile = (path) => readFileFromDisk(path, "utf8");

function statValue(text: string, key: string): number | null {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match ? Number(match[1]) : null;
}

export function parseCgroupMemoryStat(
  text: string,
  version: "v1" | "v2",
): { anon: number; file: number } | null {
  const anon = statValue(text, version === "v2" ? "anon" : "rss");
  const file = statValue(text, version === "v2" ? "file" : "cache");
  return anon === null || file === null ? null : { anon, file };
}

function parseBytes(text: string | undefined): number | undefined {
  const value = Number(text?.trim());
  return Number.isFinite(value) && value > 0 && value < UNLIMITED ? value : undefined;
}

/** cgroup v2 first, then v1; null where neither exists (macOS, WSL, bare hosts without cgroups). */
export async function readCgroupMemory(readFile: ReadFile = readText): Promise<CgroupMemory | null> {
  for (const version of ["v2", "v1"] as const) {
    const paths = CGROUP[version];
    const stat = await readFile(paths.stat).catch(() => null);
    if (stat === null) continue;
    const split = parseCgroupMemoryStat(stat, version);
    if (!split) continue;
    const [usage, limit] = await Promise.all([
      readFile(paths.usage).catch(() => undefined),
      readFile(paths.limit).catch(() => undefined),
    ]);
    return { ...split, usage: parseBytes(usage), limit: parseBytes(limit) };
  }
  return null;
}

export function parseThreadCount(procStatus: string): number | null {
  const match = /^Threads:\s+(\d+)$/m.exec(procStatus);
  return match ? Number(match[1]) : null;
}

/** Total size and count of the files under dir; zero when it doesn't exist. */
export async function directorySize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const walk = async (path: string) => {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        // the optimizer can evict a file between readdir and stat
        const size = await stat(full).then((info) => info.size).catch(() => null);
        if (size === null) continue;
        bytes += size;
        files += 1;
      }
    }
  };
  await walk(dir);
  return { bytes, files };
}

export type MemoryMetricsOptions = {
  /** Default: .next/cache/images under the working directory */
  imageCacheDir?: string;
  /** Default: 10 minutes; the walk is too slow to run on every collection */
  imageCacheIntervalMs?: number;
  readFile?: ReadFile;
};

/** Registers the memory gauges on `meter`; returns a function that stops them. */
export function registerMemoryMetrics(meter: Meter, options: MemoryMetricsOptions = {}): () => void {
  const readFile = options.readFile ?? readText;
  const imageCacheDir = options.imageCacheDir ?? join(process.cwd(), ".next", "cache", "images");
  const bytes = (name: string, description: string) =>
    meter.createObservableGauge(name, { unit: "By", description });

  const gauges = {
    rss: bytes("process.memory.usage", "Resident set size of the server process"),
    heapUsed: bytes("nodejs.memory.heap.used", "V8 heap in use"),
    heapTotal: bytes("nodejs.memory.heap.total", "V8 heap allocated"),
    heapLimit: bytes("nodejs.memory.heap.limit", "V8 heap size limit"),
    external: bytes("nodejs.memory.external", "Memory of C++ objects bound to JavaScript objects"),
    arrayBuffers: bytes("nodejs.memory.array_buffers", "Memory of ArrayBuffers and Buffers"),
    anon: bytes("container.memory.anon", "cgroup anonymous memory (v1: rss)"),
    file: bytes("container.memory.file", "cgroup page cache (v1: cache)"),
    usage: bytes("container.memory.usage", "cgroup memory usage, what the memory limit is checked against"),
    limit: bytes("container.memory.limit", "cgroup memory limit"),
    threads: meter.createObservableGauge("process.thread.count", {
      unit: "{thread}",
      description: "Threads in the server process",
    }),
    uptime: meter.createObservableGauge("process.uptime", {
      unit: "s",
      description: "Time since the server process started",
    }),
    imageCacheSize: bytes("vdc.image_cache.size", "Size of Next's optimized image cache on disk"),
    imageCacheFiles: meter.createObservableGauge("vdc.image_cache.files", {
      unit: "{file}",
      description: "Files in Next's optimized image cache",
    }),
  };
  const observables: Observable[] = Object.values(gauges);

  let imageCache: { bytes: number; files: number } | null = null;
  let walking = false;
  const walkImageCache = async () => {
    if (walking) return;
    walking = true;
    try {
      imageCache = await directorySize(imageCacheDir);
    } finally {
      walking = false;
    }
  };
  void walkImageCache();
  const timer = setInterval(() => void walkImageCache(), options.imageCacheIntervalMs ?? 600_000);
  timer.unref();

  // cgroup and /proc either exist or they don't; stop asking after the first miss
  let cgroupState: "unknown" | "yes" | "no" = "unknown";
  let threadState: "unknown" | "yes" | "no" = "unknown";

  const observe = async (result: BatchObservableResult) => {
    const memory = process.memoryUsage();
    result.observe(gauges.rss, memory.rss);
    result.observe(gauges.heapUsed, memory.heapUsed);
    result.observe(gauges.heapTotal, memory.heapTotal);
    result.observe(gauges.heapLimit, getHeapStatistics().heap_size_limit);
    result.observe(gauges.external, memory.external);
    result.observe(gauges.arrayBuffers, memory.arrayBuffers);
    result.observe(gauges.uptime, process.uptime());
    if (imageCache) {
      result.observe(gauges.imageCacheSize, imageCache.bytes);
      result.observe(gauges.imageCacheFiles, imageCache.files);
    }

    if (cgroupState !== "no") {
      const cgroup = await readCgroupMemory(readFile);
      if (cgroupState === "unknown") cgroupState = cgroup ? "yes" : "no";
      if (cgroup) {
        result.observe(gauges.anon, cgroup.anon);
        result.observe(gauges.file, cgroup.file);
        if (cgroup.usage !== undefined) result.observe(gauges.usage, cgroup.usage);
        if (cgroup.limit !== undefined) result.observe(gauges.limit, cgroup.limit);
      }
    }

    if (threadState !== "no") {
      const status = await readFile("/proc/self/status").catch(() => null);
      const threads = status === null ? null : parseThreadCount(status);
      if (threadState === "unknown") threadState = threads === null ? "no" : "yes";
      if (threads !== null) result.observe(gauges.threads, threads);
    }
  };

  meter.addBatchObservableCallback(observe, observables);
  return () => {
    clearInterval(timer);
    meter.removeBatchObservableCallback(observe, observables);
  };
}
