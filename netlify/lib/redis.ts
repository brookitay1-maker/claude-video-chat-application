import type { Kv } from "./store.ts";

/**
 * Storage on Vercel: Upstash Redis over HTTP. The free plan counts commands, so everything under one
 * "folder" is one hash: `peer/<call>/<person>` is the field <person> of the hash `peer/<call>/`.
 */
const SET = `local old = redis.call('HGET', KEYS[1], ARGV[1])
if ARGV[3] == 'new' and old then return 0 end
if ARGV[3] == 'match' and old ~= ARGV[4] then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[5])
return 1`;
const DAY = 86_400;
/** People and connection messages matter only during a call; the rest is kept for half a year after the last change. */
const ttl = (dir: string) => (/^(peer|mail)\//.test(dir) ? DAY : 180 * DAY);

const split = (key: string) => {
  const i = key.lastIndexOf("/") + 1;
  return [key.slice(0, i), key.slice(i)] as const;
};

export function redisKv(url: string, token: string): Kv {
  async function run<T>(...command: (string | number)[]): Promise<T> {
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(10_000),
    });
    const out = (await r.json().catch(() => ({}))) as { result?: T; error?: string };
    if (!r.ok || out.error) throw new Error(`storage failed: ${r.status} ${out.error ?? ""}`);
    return out.result as T;
  }
  return {
    async get<T>(key: string) {
      const raw = await run<string | null>("HGET", ...split(key));
      return raw === null ? null : { value: JSON.parse(raw) as T, etag: raw };
    },
    async set(key, value, etag) {
      const [dir, field] = split(key);
      const how = etag === null ? "new" : etag ? "match" : "any";
      return (await run<number>("EVAL", SET, 1, dir, field, JSON.stringify(value), how, etag ?? "", ttl(dir))) === 1;
    },
    async list(prefix) {
      return (await run<string[]>("HKEYS", prefix)).map((f) => prefix + f);
    },
    async entries<T>(prefix: string) {
      const flat = await run<string[]>("HGETALL", prefix);
      const out: { key: string; value: T }[] = [];
      for (let i = 0; i < flat.length; i += 2) out.push({ key: prefix + flat[i], value: JSON.parse(flat[i + 1]) as T });
      return out;
    },
    async del(key) {
      await run("HDEL", ...split(key));
    },
  };
}
