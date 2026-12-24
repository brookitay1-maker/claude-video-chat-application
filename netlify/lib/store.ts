import { getStore } from "@netlify/blobs";

/** Minimal key-value contract, so handlers can be tested without Netlify. */
export interface Kv {
  get<T>(key: string): Promise<{ value: T; etag?: string } | null>;
  /** Returns false when the condition did not hold. `etag: null` means "only if new". */
  set(key: string, value: unknown, etag?: string | null): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  del(key: string): Promise<void>;
}

export function blobKv(): Kv {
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
