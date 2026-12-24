import { getStore } from "@netlify/blobs";
import { redisKv } from "./redis.ts";

/** Minimal key-value contract, so handlers can be tested without Netlify. */
export interface Kv {
  get<T>(key: string): Promise<{ value: T; etag?: string } | null>;
  /** Returns false when the condition did not hold. `etag: null` means "only if new". */
  set(key: string, value: unknown, etag?: string | null): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  del(key: string): Promise<void>;
  /** Everything under a prefix in one request, where the storage can do that. */
  entries?<T>(prefix: string): Promise<{ key: string; value: T }[]>;
}

export async function entries<T>(kv: Kv, prefix: string): Promise<{ key: string; value: T }[]> {
  if (kv.entries) return kv.entries<T>(prefix);
  const all = await Promise.all((await kv.list(prefix)).map(async (key) => ({ key, found: await kv.get<T>(key) })));
  return all.flatMap(({ key, found }) => (found ? [{ key, value: found.value }] : []));
}

/** Vercel's Upstash integration sets the KV_ names. */
const redis = () => {
  const e = process.env;
  return [e.KV_REST_API_URL ?? e.UPSTASH_REDIS_REST_URL, e.KV_REST_API_TOKEN ?? e.UPSTASH_REDIS_REST_TOKEN] as const;
};
export const storageReady = () => redis().every(Boolean);

/** Redis where it is connected (Vercel), otherwise Netlify Blobs. */
export function openKv(): Kv {
  const [url, token] = redis();
  return url && token ? redisKv(url, token) : blobKv();
}

function blobKv(): Kv {
  const store = getStore({ name: "meetings", consistency: "strong" });
  return {
    async get<T>(key: string) {
      const r = await store.getWithMetadata(key, { type: "json" });
      return r ? { value: r.data as T, etag: r.etag } : null;
    },
    async set(key, value, etag) {
      const cond = etag === null ? { onlyIfNew: true as const } : etag ? { onlyIfMatch: etag } : {};
      return (await store.setJSON(key, value, cond)).modified;
    },
    async list(prefix) {
      return (await store.list({ prefix })).blobs.map((b) => b.key);
    },
    async del(key) {
      await store.delete(key);
    },
  };
}

/** Read-modify-write that retries if someone else wrote in between. */
export async function update<T>(kv: Kv, key: string, fn: (v: T) => T | null): Promise<T | null> {
  for (let i = 0; i < 6; i++) {
    const cur = await kv.get<T>(key);
    if (!cur) return null;
    const next = fn(structuredClone(cur.value));
    if (!next) return cur.value;
    if (await kv.set(key, next, cur.etag)) return next;
  }
  throw new Error(`too much contention on ${key}`);
}
