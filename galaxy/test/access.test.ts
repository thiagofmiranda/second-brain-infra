import { beforeAll, describe, expect, it } from "vitest";
import { verifyAccessJwt } from "../src/access";
import worker, { type Env, notePath, noteResponse } from "../src/worker";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag";
const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) =>
  btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let pair: CryptoKeyPair;
let jwk: JsonWebKey;

beforeAll(async () => {
  pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" } as unknown as JsonWebKey;
});

async function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "k1" }) {
  const now = Math.floor(Date.now() / 1000);
  const body = { iss: `https://${TEAM}`, aud: [AUD], email: "Me@Example.com", exp: now + 600, ...claims };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

const check = () => ({
  teamDomain: TEAM,
  audience: AUD,
  emails: ["me@example.com"],
  keys: async (kid: string) => (kid === "k1" ? jwk : undefined),
});

describe("verifyAccessJwt", () => {
  it("accepts a good token", async () => {
    expect(await verifyAccessJwt(await token({}), check())).toEqual({ email: "me@example.com" });
  });

  it.each([
    [{ iss: "https://other.cloudflareaccess.com" }, "wrong issuer"],
    [{ aud: ["other"] }, "wrong audience"],
    [{ exp: 1 }, "expired"],
    [{ email: "someone@else.com" }, "not allowed"],
    [{ email: undefined }, "not allowed"],
  ])("refuses %o", async (claims, msg) => {
    await expect(verifyAccessJwt(await token(claims), check())).rejects.toThrow(msg);
  });

  it("refuses no token, other algorithms, unknown keys and tampering", async () => {
    await expect(verifyAccessJwt(null, check())).rejects.toThrow("no Access token");
    await expect(verifyAccessJwt(await token({}, { alg: "HS256", kid: "k1" }), check())).rejects.toThrow("algorithm");
    await expect(verifyAccessJwt(await token({}, { alg: "RS256", kid: "k9" }), check())).rejects.toThrow("unknown key");
    const [h, , s] = (await token({})).split(".");
    const forged = `${h}.${b64url(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], email: "me@example.com", exp: 9e9 }))}.${s}`;
    await expect(verifyAccessJwt(forged, check())).rejects.toThrow("bad signature");
  });
});

describe("worker", () => {
  const env = {
    ASSETS: { fetch: async () => new Response("x") } as unknown as Fetcher,
    GRAPH_KV: { get: async () => null } as unknown as KVNamespace,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ALLOWED_EMAILS: "me@example.com",
  } as Env;

  it("refuses requests without an Access token, with security headers", async () => {
    const res = await worker.fetch(new Request("https://galaxy.example.com/graph.json"), env);
    expect(res.status).toBe(403);
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("note text", () => {
  const db = (row: unknown) =>
    ({ prepare: () => ({ bind: (p: string) => ({ first: async () => (row ? { path: p, ...(row as object) } : null) }) }) }) as unknown as D1Database;

  it("validates paths", () => {
    for (const bad of [null, "", "a.txt", "/abs.md", "../x.md", "a/../b.md", "a//b.md", "a\b.md", "a\u0000.md", `${"a".repeat(300)}.md`]) {
      expect(notePath(bad)).toBeNull();
    }
    expect(notePath("wiki/projects/Café.md")).toBe("wiki/projects/Café.md");
  });

  it("answers from the mirror, flags untrusted notes, no-store", async () => {
    const res = await noteResponse(db({ title: "T", trusted: 1, mtime: 1, content: "hi" }), "wiki/t.md");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toMatchObject({ path: "wiki/t.md", trusted: true, content: "hi" });
    const raw = await noteResponse(db({ title: "R", trusted: 1, mtime: 1, content: "x" }), "raw/inbox/r.md");
    expect(((await raw.json()) as { trusted: boolean }).trusted).toBe(false);
  });

  it("404 when missing, 400 on a bad path, 501 without the database", async () => {
    expect((await noteResponse(db(null), "wiki/none.md")).status).toBe(404);
    expect((await noteResponse(db(null), "../etc.md")).status).toBe(400);
    expect((await noteResponse(undefined, "wiki/t.md")).status).toBe(501);
  });
});
