/**
 * Checks the token Cloudflare Access adds to every request it lets through
 * (`Cf-Access-Jwt-Assertion`). Access already blocks everyone else at the edge; this
 * second check means a mistake in the dashboard (policy removed, hostname changed)
 * does not open the graph.
 */

export interface AccessCheck {
  teamDomain: string; // e.g. myteam.cloudflareaccess.com
  audience: string; // the Access application's AUD tag
  emails: string[]; // allowed e-mails, lower case
  keys: (kid: string) => Promise<JsonWebKey | undefined>;
  now?: number; // seconds, for tests
}

const dec = new TextDecoder();
const enc = new TextEncoder();

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export async function verifyAccessJwt(token: string | null, check: AccessCheck): Promise<{ email: string }> {
  if (!token) throw new Error("no Access token");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [h, p, s] = parts;
  const header = JSON.parse(dec.decode(fromB64url(h))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("unexpected algorithm");
  const jwk = await check.keys(header.kid);
  if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), enc.encode(`${h}.${p}`)))) {
    throw new Error("bad signature");
  }
  const claims = JSON.parse(dec.decode(fromB64url(p))) as Record<string, unknown>;
  const now = check.now ?? Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== `https://${check.teamDomain}`) throw new Error("wrong issuer");
  if (!aud.includes(check.audience)) throw new Error("wrong audience");
  if (typeof claims.exp !== "number" || claims.exp < now - 30) throw new Error("expired");
  if (typeof claims.nbf === "number" && claims.nbf > now + 30) throw new Error("not yet valid");
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
  if (!email || !check.emails.includes(email)) throw new Error("e-mail not allowed");
  return { email };
}

let cache: { keys: JsonWebKey[]; at: number } | null = null;

/** Access signing keys, cached for an hour; refetched once when a token names an unknown key. */
export function accessKeys(teamDomain: string) {
  const load = async (force: boolean) => {
    if (!force && cache && Date.now() - cache.at < 3600_000) return cache.keys;
    const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error(`certs: ${res.status}`);
    cache = { keys: ((await res.json()) as { keys: JsonWebKey[] }).keys, at: Date.now() };
    return cache.keys;
  };
  const find = (keys: JsonWebKey[], kid: string) => keys.find((k) => (k as { kid?: string }).kid === kid);
  return async (kid: string) => find(await load(false), kid) ?? find(await load(true), kid);
}
