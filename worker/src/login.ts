/**
 * OAuth login for the MCP clients (Claude app, Claude Code), delegated to
 * Cloudflare Access as an OIDC identity provider ("Access for SaaS" app).
 *
 *   client ──/authorize──► Worker ──► Access login (IdP + MFA) ──/callback──► Worker
 *          ◄── code (workers-oauth-provider) ◄── id_token checked, e-mail allowed
 *
 * Guards: redirect URIs from an allowlist (a stranger's client cannot receive
 * codes even if you click their link), state bound to the browser by a signed
 * cookie, PKCE and nonce on the Access leg, id_token signature/issuer/audience/
 * expiry/nonce checked, and only the e-mails in ALLOWED_EMAILS get a grant.
 */
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import { type Env, list } from "./env";

const STATE_TTL = 600; // seconds
const COOKIE = "__Host-brain-login";

// ------------------------------------------------------------------ helpers

const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function page(status: number, message: string): Response {
  const html = `<!doctype html><meta charset="utf-8"><title>Second brain</title>
<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">
<h1 style="font-size:1.2rem">Second brain</h1><p>${message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p></body>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  });
}

// ------------------------------------------------------------------ policy

/**
 * Exact match, except entries written as `http://localhost:*\/path` (or
 * 127.0.0.1), which allow any port on that loopback host and path: Claude Code
 * listens on a random local port.
 */
export function redirectAllowed(uri: string, allowed: string[]): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  return allowed.some((entry) => {
    if (!entry.includes(":*")) return entry === uri;
    const e = new URL(entry.replace(":*", ""));
    return (
      u.protocol === e.protocol && u.hostname === e.hostname && u.pathname === e.pathname &&
      ["localhost", "127.0.0.1", "[::1]"].includes(e.hostname) && !u.username && !u.password
    );
  });
}

export function emailAllowed(email: unknown, allowed: string[]): email is string {
  return typeof email === "string" && allowed.map((a) => a.toLowerCase()).includes(email.toLowerCase());
}

// ------------------------------------------------------------------ OIDC

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

let discoveryCache: { issuer: string; at: number; doc: Discovery } | null = null;
let jwksCache: { uri: string; at: number; keys: JsonWebKey[] } | null = null;

async function discovery(env: Env): Promise<Discovery> {
  const issuer = env.ACCESS_ISSUER.replace(/\/$/, "");
  if (discoveryCache?.issuer === issuer && Date.now() - discoveryCache.at < 3600_000) return discoveryCache.doc;
  const res = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
  const doc = (await res.json()) as Discovery;
  if (doc.issuer.replace(/\/$/, "") !== issuer) throw new Error("OIDC issuer mismatch");
  discoveryCache = { issuer, at: Date.now(), doc };
  return doc;
}

async function jwks(uri: string, refresh = false): Promise<JsonWebKey[]> {
  if (!refresh && jwksCache?.uri === uri && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch(uri);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const { keys } = (await res.json()) as { keys: JsonWebKey[] };
  jwksCache = { uri, at: Date.now(), keys };
  return keys;
}

export interface IdTokenCheck {
  issuer: string;
  audience: string;
  nonce: string;
  keys: (kid: string) => Promise<JsonWebKey | undefined>;
  now?: number; // seconds, for tests
}

/** Verifies an RS256 id_token and returns its claims; throws on any problem. */
export async function verifyIdToken(token: string, check: IdTokenCheck): Promise<Record<string, unknown>> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed id_token");
  const [h, p, s] = parts;
  const header = JSON.parse(new TextDecoder().decode(fromB64url(h))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("unexpected id_token algorithm");
  const jwk = await check.keys(header.kid);
  if (!jwk) throw new Error("unknown id_token key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), enc.encode(`${h}.${p}`));
  if (!ok) throw new Error("bad id_token signature");
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(p))) as Record<string, unknown>;
  const now = check.now ?? Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (String(claims.iss).replace(/\/$/, "") !== check.issuer.replace(/\/$/, "")) throw new Error("wrong id_token issuer");
  if (!aud.includes(check.audience)) throw new Error("wrong id_token audience");
  if (typeof claims.exp !== "number" || claims.exp < now - 30) throw new Error("expired id_token");
  if (claims.nonce !== check.nonce) throw new Error("wrong id_token nonce");
  return claims;
}

// ------------------------------------------------------------------ routes

interface LoginState {
  oauthReqInfo: AuthRequest;
  verifier: string;
  nonce: string;
}

async function authorize(request: Request, env: Env): Promise<Response> {
  const oauthReqInfo = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  if (!(await env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId))) return page(400, "Unknown client.");
  if (!redirectAllowed(oauthReqInfo.redirectUri, list(env.ALLOWED_REDIRECTS))) {
    return page(400, "This app is not allowed to sign in to this server.");
  }
  const id = random(18);
  const verifier = random(32);
  const nonce = random(18);
  await env.OAUTH_KV.put(`login:${id}`, JSON.stringify({ oauthReqInfo, verifier, nonce } satisfies LoginState), {
    expirationTtl: STATE_TTL,
  });
  const oidc = await discovery(env);
  const url = new URL(oidc.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: env.ACCESS_CLIENT_ID,
    redirect_uri: new URL("/callback", request.url).href,
    scope: "openid email",
    state: id,
    nonce,
    code_challenge: b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier))),
    code_challenge_method: "S256",
  }).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      "Set-Cookie": `${COOKIE}=${id}.${await hmac(env.COOKIE_SECRET, id)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL}`,
    },
  });
}

async function callback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const id = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  const [cid, sig] = (cookie(request, COOKIE) ?? "").split(".");
  if (!id || !code || cid !== id || !sig || !safeEqual(sig, await hmac(env.COOKIE_SECRET, id))) {
    return page(400, "Login expired or started in another browser. Try connecting again.");
  }
  const raw = await env.OAUTH_KV.get(`login:${id}`);
  await env.OAUTH_KV.delete(`login:${id}`); // one use only
  if (!raw) return page(400, "Login expired. Try connecting again.");
  const state = JSON.parse(raw) as LoginState;

  const oidc = await discovery(env);
  const tokenRes = await fetch(oidc.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: new URL("/callback", request.url).href,
      client_id: env.ACCESS_CLIENT_ID,
      client_secret: env.ACCESS_CLIENT_SECRET,
      code_verifier: state.verifier,
    }),
  });
  if (!tokenRes.ok) return page(502, "Cloudflare Access refused the login.");
  const { id_token } = (await tokenRes.json()) as { id_token?: string };
  if (!id_token) return page(502, "Cloudflare Access sent no identity.");

  let claims: Record<string, unknown>;
  try {
    claims = await verifyIdToken(id_token, {
      issuer: oidc.issuer,
      audience: env.ACCESS_CLIENT_ID,
      nonce: state.nonce,
      keys: async (kid) =>
        (await jwks(oidc.jwks_uri)).find((k) => (k as { kid?: string }).kid === kid) ??
        (await jwks(oidc.jwks_uri, true)).find((k) => (k as { kid?: string }).kid === kid),
    });
  } catch (e) {
    console.log(JSON.stringify({ login: "refused", reason: (e as Error).message }));
    return page(403, "Login could not be verified.");
  }
  if (!emailAllowed(claims.email, list(env.ALLOWED_EMAILS))) {
    console.log(JSON.stringify({ login: "refused", reason: "email not allowed" }));
    return page(403, "This account is not allowed.");
  }
  // Check again: the request info came back from storage, not from the client.
  if (!redirectAllowed(state.oauthReqInfo.redirectUri, list(env.ALLOWED_REDIRECTS))) {
    return page(400, "This app is not allowed to sign in to this server.");
  }
  const email = claims.email.toLowerCase();
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: state.oauthReqInfo,
    userId: email,
    metadata: { label: email },
    scope: state.oauthReqInfo.scope,
    props: { email },
  });
  console.log(JSON.stringify({ login: "ok", client: state.oauthReqInfo.clientId }));
  return new Response(null, {
    status: 302,
    headers: { Location: redirectTo, "Set-Cookie": `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` },
  });
}

/** defaultHandler of the OAuthProvider: everything that is not /mcp or an OAuth endpoint. */
export async function handleLogin(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === "/authorize") return authorize(request, env);
  if (request.method === "GET" && pathname === "/callback") return callback(request, env);
  if (request.method === "GET" && pathname === "/") return page(200, "Private MCP server. Nothing to see here.");
  return new Response("Not found", { status: 404 });
}
