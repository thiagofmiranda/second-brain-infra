import { describe, expect, it } from "vitest";
import { ftsQuery } from "../src/fallback";
import { b64url, emailAllowed, redirectAllowed, verifyIdToken } from "../src/login";

const ALLOWED = [
  "https://claude.ai/api/mcp/auth_callback",
  "http://localhost:*/callback",
  "http://127.0.0.1:*/callback",
];

describe("redirectAllowed", () => {
  it("accepts the listed URIs and any loopback port", () => {
    expect(redirectAllowed("https://claude.ai/api/mcp/auth_callback", ALLOWED)).toBe(true);
    expect(redirectAllowed("http://localhost:53123/callback", ALLOWED)).toBe(true);
    expect(redirectAllowed("http://127.0.0.1:9/callback", ALLOWED)).toBe(true);
  });
  it("refuses look-alikes", () => {
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback/../x",
      "https://claude.ai.evil.test/api/mcp/auth_callback",
      "https://evil.test/?https://claude.ai/api/mcp/auth_callback",
      "http://localhost:80@evil.test/callback",
      "http://user:pw@localhost:8080/callback",
      "http://localhost:8080/other",
      "https://localhost:8080/callback",
      "not a url",
    ]) expect(redirectAllowed(uri, ALLOWED), uri).toBe(false);
  });
});

describe("emailAllowed", () => {
  it("is case-insensitive and exact", () => {
    expect(emailAllowed("Me@Example.com", ["me@example.com"])).toBe(true);
    expect(emailAllowed("me@example.com.evil", ["me@example.com"])).toBe(false);
    expect(emailAllowed(undefined, ["me@example.com"])).toBe(false);
  });
});

describe("ftsQuery", () => {
  it("quotes words and drops operators", () => {
    expect(ftsQuery('busca "híbrida" OR NEAR(x) -sqlite*')).toBe('"busca" OR "híbrida" OR "or" OR "near" OR "sqlite"');
    expect(ftsQuery("?? !")).toBeNull();
  });
});

describe("verifyIdToken", async () => {
  const enc = new TextEncoder();
  const gen = () =>
    crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true, ["sign", "verify"],
    ) as Promise<CryptoKeyPair>;
  const pair = await gen();
  const other = await gen();
  const jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid: "k1" } as JsonWebKey;
  const now = 1_800_000_000;
  const base = { iss: "https://team.example.test/cdn-cgi/access/sso/oidc/abc", aud: "abc", exp: now + 60, nonce: "n1", email: "me@example.com" };

  async function sign(claims: object, key = pair.privateKey, header: object = { alg: "RS256", kid: "k1" }) {
    const h = b64url(enc.encode(JSON.stringify(header)));
    const p = b64url(enc.encode(JSON.stringify(claims)));
    const s = b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${h}.${p}`)));
    return `${h}.${p}.${s}`;
  }
  const check = { issuer: base.iss, audience: "abc", nonce: "n1", now, keys: async (kid: string) => (kid === "k1" ? jwk : undefined) };

  it("accepts a good token", async () => {
    expect((await verifyIdToken(await sign(base), check)).email).toBe("me@example.com");
  });
  it.each([
    ["issuer", { ...base, iss: "https://evil.test" }],
    ["audience", { ...base, aud: "other" }],
    ["expiry", { ...base, exp: now - 600 }],
    ["nonce", { ...base, nonce: "n2" }],
  ])("refuses a wrong %s", async (_name, claims) => {
    await expect(verifyIdToken(await sign(claims), check)).rejects.toThrow();
  });
  it("refuses another key, an unknown kid and alg none", async () => {
    await expect(verifyIdToken(await sign(base, other.privateKey), check)).rejects.toThrow();
    await expect(verifyIdToken(await sign(base, pair.privateKey, { alg: "RS256", kid: "k2" }), check)).rejects.toThrow();
    const none = `${b64url(enc.encode('{"alg":"none","kid":"k1"}'))}.${b64url(enc.encode(JSON.stringify(base)))}.`;
    await expect(verifyIdToken(none, check)).rejects.toThrow();
  });
});
