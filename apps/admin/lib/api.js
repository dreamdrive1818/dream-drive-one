import {
  cacheGeneration,
  cacheKey,
  clearGets,
  getInflight,
  invalidateByPath,
  isFresh,
  peekGet,
  setGet,
  setInflight,
  ttlForPath,
} from "./get-cache";

function apiBase() {
  if (typeof window === "undefined") {
    return process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4000";
  }
  return "";
}

export function getToken() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("dd_token") || "";
}

export function setToken(token) {
  if (token) {
    if (localStorage.getItem("dd_token") !== token) clearGets();
    localStorage.setItem("dd_token", token);
  }
  else {
    localStorage.removeItem("dd_token");
    clearGets();
  }
}

export function getOpsCity() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("dd_ops_city") || "";
}

export function getOpsBranch() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("dd_ops_branch") || "";
}

export function setOpsScope(cityId, branchId) {
  if (typeof window === "undefined") return;
  const nextCity = cityId || "";
  const nextBranch = branchId || "";
  if (nextCity) localStorage.setItem("dd_ops_city", nextCity);
  else localStorage.removeItem("dd_ops_city");
  if (nextBranch) localStorage.setItem("dd_ops_branch", nextBranch);
  else localStorage.removeItem("dd_ops_branch");
  window.dispatchEvent(new CustomEvent("dd-ops-scope", { detail: { cityId: nextCity, branchId: nextBranch } }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNetworkError(err) {
  if (!err) return false;
  if (err.name === "TypeError") return true;
  return /failed to fetch|networkerror|network request failed|load failed|econnrefused|err_connection/i.test(
    String(err.message || "")
  );
}

function requestKey(path) {
  return cacheKey("GET", getOpsCity(), getOpsBranch(), path);
}

export function peekApi(path) {
  return peekGet(requestKey(path));
}

export function seedApi(path, data) {
  if (data === undefined) return;
  setGet(requestKey(path), data);
}

export function prefetch(paths) {
  void Promise.all(paths.map((path) => api(path).catch(() => undefined)));
}

export function clearApiCache() {
  clearGets();
}

function announce(type, detail) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(type, { detail }));
}

export async function api(path, options = {}) {
  const { retries: retriesOpt, cache: cacheMode, quiet, ...rest } = options;
  const method = String(rest.method || "GET").toUpperCase();
  const key = requestKey(path);

  if (method === "GET") {
    if (cacheMode !== false) {
      const cached = peekGet(key);
      if (cached !== undefined && isFresh(key, ttlForPath(path))) return cached;
      const pending = getInflight(key);
      if (pending) return pending;
    }
    const gen = cacheGeneration();
    const request = runFetch(path, rest, retriesOpt, method).then((data) => {
      setGet(key, data, gen);
      return data;
    });
    if (cacheMode !== false) setInflight(key, request);
    return request;
  }

  const silent = quiet || /\/bookings\/preview$/.test(path);
  if (!silent) announce("dd-busy", 1);
  try {
    const data = await runFetch(path, rest, retriesOpt, method);
    if (invalidateByPath(path)) announce("dd-mutated", { path, method });
    return data;
  } catch (err) {
    if (invalidateByPath(path)) announce("dd-mutated", { path, method, failed: true });
    throw err;
  } finally {
    if (!silent) announce("dd-busy", -1);
  }
}

/** Fetch a protected file through the same-origin proxy. */
export async function apiBlob(path) {
  const res = await fetch(`${apiBase()}${path}`, {
    headers: {
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(getOpsCity() ? { "x-ops-city-id": getOpsCity() } : {}),
      ...(getOpsBranch() ? { "x-ops-branch-id": getOpsBranch() } : {}),
    },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || "Could not open this file");
  }
  return res.blob();
}

export async function openPdf(path) {
  const tab = window.open("", "_blank");
  try {
    const blob = await apiBlob(path);
    const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

async function runFetch(path, rest, retriesOpt, method) {
  const retries = retriesOpt ?? (/^(GET|HEAD)$/i.test(method) ? 1 : 0);
  const isForm = typeof FormData !== "undefined" && rest.body instanceof FormData;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${apiBase()}${path}`, {
        method,
        headers: {
          ...(isForm ? {} : { "content-type": "application/json" }),
          ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
          ...(getOpsCity() ? { "x-ops-city-id": getOpsCity() } : {}),
          ...(getOpsBranch() ? { "x-ops-branch-id": getOpsBranch() } : {}),
          ...(rest.headers || {}),
        },
        body: rest.body == null ? undefined : isForm ? rest.body : JSON.stringify(rest.body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = Array.isArray(data.message) ? data.message.join(", ") : data.message;
        const err = new Error(message || data.error || res.statusText || `Request failed (${res.status})`);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    } catch (err) {
      lastError = err;
      const retryable = isNetworkError(err) && attempt < retries;
      if (!retryable) break;
      await sleep(400 * (attempt + 1));
    }
  }

  if (isNetworkError(lastError)) {
    const err = new Error("Can't reach the server. Check your connection and try again.");
    err.cause = lastError;
    throw err;
  }
  throw lastError;
}
