type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_TRACKED_KEYS = 50_000;

function prune(now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/** Fixed-window limiter. The app runs as a single process, so in-memory state is sufficient. */
export function isRateLimited(
  key: string,
  limit: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_TRACKED_KEYS) prune(now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

type HeaderSource = { get(name: string): string | null };

/**
 * The visitor's IP address. App Platform puts it in `do-connecting-ip`; its
 * `x-forwarded-for` holds DigitalOcean's own ingress server, so that's only
 * for other hosts.
 */
export function clientIpFrom(headerSource: HeaderSource, socketAddress?: string): string {
  return (
    headerSource.get("do-connecting-ip") ??
    headerSource.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    socketAddress ??
    "unknown"
  );
}
