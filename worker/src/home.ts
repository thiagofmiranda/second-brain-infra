import type { Env } from "./env";

/** brain-core could not be reached (timeout, tunnel down, 5xx): use the D1 fallback. */
export class HomeOffline extends Error {}

/** brain-core answered with a client error (bad input, note not found): show it as is. */
export class HomeError extends Error {}

/**
 * Calls brain-core's JSON API through the tunnel. Cloudflare Access checks the
 * service token at the edge; brain-core checks the resulting JWT again.
 */
type CallInit = { method?: "GET" | "POST"; body?: unknown; query?: Record<string, string> };

export async function callHome<T = unknown>(env: Env, path: string, init: CallInit = {}): Promise<T> {
  const res = await fetchHome(env, path, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new HomeError(data.error ?? `home answered ${res.status}`);
  return data as T;
}

/** Same as callHome, but returns the body as text without parsing it (large JSON stays cheap). */
export async function callHomeRaw(env: Env, path: string, init: CallInit = {}): Promise<string> {
  const res = await fetchHome(env, path, init);
  if (!res.ok) throw new HomeError(`home answered ${res.status}`);
  return res.text();
}

async function fetchHome(env: Env, path: string, init: CallInit): Promise<Response> {
  const url = new URL(path, env.HOME_URL);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const timeout = Number(env.HOME_TIMEOUT_MS ?? 10000);
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        "CF-Access-Client-Id": env.HOME_CLIENT_ID,
        "CF-Access-Client-Secret": env.HOME_CLIENT_SECRET,
        "Content-Type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeout),
      redirect: "manual", // an Access login redirect means the token was refused
    });
  } catch (e) {
    throw new HomeOffline(`home unreachable: ${(e as Error).name}`);
  }
  if (res.status >= 300 && res.status < 400) throw new HomeOffline("home refused the service token");
  if (res.status >= 500 || res.status === 401 || res.status === 403) {
    throw new HomeOffline(`home answered ${res.status}`);
  }
  return res;
}

/** Runs one of the six tools at home and returns its `result`. */
export async function homeTool<T = unknown>(env: Env, tool: string, args: Record<string, unknown>): Promise<T> {
  const data = await callHome<{ result: T }>(env, `/api/${tool}`, { body: args });
  return data.result;
}
