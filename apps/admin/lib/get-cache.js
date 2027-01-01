const store = new Map();
const inflight = new Map();
let generation = 0;

export function cacheKey(...parts) {
  return parts.map((part) => (part == null ? "" : String(part))).join("|");
}

export function ttlForPath(path) {
  const p = String(path || "").split("?")[0];
  if (p === "/v1/me") return 90_000;
  if (p.startsWith("/v1/public/cities") || p.startsWith("/v1/admin/cities") || p.startsWith("/v1/admin/branches")) {
    return 60_000;
  }
  if (p.startsWith("/v1/admin/partners") || p.startsWith("/v1/admin/car-models")) return 30_000;
  if (
    p.startsWith("/v1/public/search") ||
    p.startsWith("/v1/public/catalog-config") ||
    p.startsWith("/v1/public/home") ||
    p.startsWith("/v1/public/config")
  ) {
    return 45_000;
  }
  return 8_000;
}

export function cacheGeneration() {
  return generation;
}

export function peekGet(key) {
  return store.get(key)?.data;
}

export function isFresh(key, ttl) {
  const row = store.get(key);
  if (!row) return false;
  return Date.now() - row.at < ttl;
}

export function setGet(key, data, gen = generation) {
  if (gen !== generation) return;
  store.set(key, { at: Date.now(), data });
}

export function getInflight(key) {
  return inflight.get(key);
}

export function setInflight(key, promise) {
  inflight.set(key, promise);
  const done = () => {
    if (inflight.get(key) === promise) inflight.delete(key);
  };
  promise.then(done, done);
}

export function clearGets() {
  generation += 1;
  store.clear();
  inflight.clear();
}

/** Any write can affect several sections, so drop every cached read except the session. */
export function invalidateByPath(path) {
  const p = String(path || "");
  if (/\/v1\/auth\//i.test(p) || /\/bookings\/preview$/.test(p)) return false;
  const keepMe = !/^\/v1\/me(\?|$)/.test(p) && !/staff/i.test(p);
  generation += 1;
  inflight.clear();
  for (const key of [...store.keys()]) {
    if (keepMe && key.endsWith("|/v1/me")) continue;
    store.delete(key);
  }
  return true;
}
