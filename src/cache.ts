import { createClient } from "redis";
import { env } from "./base";
export const redis = env.REDIS_URL
  ? createClient({ url: env.REDIS_URL, disableOfflineQueue: true })
  : null;
export const loginKey = (email: string) => "oni:login:" + email.toLowerCase();
export async function connectCache() {
  if (!redis) return;
  redis.on("error", (e) => console.error(e.message));
  await redis.connect();
}
const local = new Map<string, string>();
export async function saveSession(key: string, id: string, ttl: number) {
  if (redis) await redis.set(key, id, { EX: ttl });
  else {
    local.set(key, id);
    setTimeout(() => local.delete(key), ttl * 1000).unref();
  }
}
export async function findSession(key: string, consume = false) {
  if (redis) return consume ? redis.getDel(key) : redis.get(key);
  const id = local.get(key);
  if (consume) local.delete(key);
  return id;
}
