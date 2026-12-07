/**
 * brain-galaxy: serves the galaxy page and the latest graph.json, only to the allowed
 * e-mail behind Cloudflare Access. graph.json comes from GRAPH_KV, which the brain-mcp
 * cron fills from home once an hour; this Worker never talks to home.
 * /note?path=… reads one note's text from the brain-mcp D1 mirror (DB, optional): the
 * text is already there for the connector's offline fallback, so no new copy is made.
 */
import { accessKeys, verifyAccessJwt } from "./access";

export interface Env {
  ASSETS: Fetcher;
  GRAPH_KV: KVNamespace;
  ACCESS_TEAM_DOMAIN: string; // myteam.cloudflareaccess.com
  ACCESS_AUD: string; // AUD tag of the galaxy's Access application
  ALLOWED_EMAILS: string; // comma separated
  DB?: D1Database; // brain-mcp's mirror; without it the page shows no note text
}

const MAX_PATH = 300;

/** A vault-relative Markdown path, or null. D1 only holds such paths; this keeps odd input out of the query. */
export function notePath(raw: string | null): string | null {
  if (!raw || raw.length > MAX_PATH || !raw.endsWith(".md")) return null;
  if (raw.startsWith("/") || raw.includes("\\") || raw.split("/").some((p) => p === "" || p === "." || p === "..")) return null;
  if (/[\u0000-\u001f]/.test(raw)) return null;
  return raw;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders(new Headers({ "Content-Type": "application/json; charset=utf-8" })),
  });

/** One note from the mirror, as JSON. Untrusted notes (raw/, web clips) are flagged for the page. */
export async function noteResponse(db: D1Database | undefined, raw: string | null): Promise<Response> {
  if (!db) return json({ error: "note text is not available here" }, 501);
  const path = notePath(raw);
  if (!path) return json({ error: "bad path" }, 400);
  const row = await db
    .prepare("SELECT path, title, trusted, mtime, content FROM notes WHERE path = ?1")
    .bind(path)
    .first<{ path: string; title: string; trusted: number; mtime: number; content: string }>();
  if (!row) return json({ error: "not in the mirror yet" }, 404);
  const untrusted = row.path.startsWith("raw/") || !row.trusted;
  return json({ path: row.path, title: row.title, trusted: !untrusted, mtime: row.mtime, content: row.content });
}

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

let importMapHash: string | null = null;

/** CSP allows exactly one inline script: the import map in index.html, by hash. */
async function hashImportMap(html: string): Promise<string> {
  if (importMapHash) return importMapHash;
  const m = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  if (!m) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(m[1]));
  importMapHash = `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  return importMapHash;
}

export function securityHeaders(headers: Headers, scriptHash = "", cache = "private, no-store"): Headers {
  headers.set(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      `script-src 'self' ${scriptHash}`.trim(),
      "style-src 'self'",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Cache-Control", cache);
  return headers;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      await verifyAccessJwt(request.headers.get("Cf-Access-Jwt-Assertion"), {
        teamDomain: env.ACCESS_TEAM_DOMAIN,
        audience: env.ACCESS_AUD,
        emails: list(env.ALLOWED_EMAILS),
        keys: accessKeys(env.ACCESS_TEAM_DOMAIN),
      });
    } catch (e) {
      console.log(JSON.stringify({ refused: (e as Error).message }));
      return new Response("Forbidden", { status: 403, headers: securityHeaders(new Headers()) });
    }

    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: securityHeaders(new Headers()) });
    }
    if (url.pathname === "/note") return noteResponse(env.DB, url.searchParams.get("path"));
    if (url.pathname === "/graph.json") {
      const graph = await env.GRAPH_KV.get("graph.json", "stream");
      if (!graph) return new Response("No graph yet", { status: 404, headers: securityHeaders(new Headers()) });
      const headers = securityHeaders(new Headers({ "Content-Type": "application/json; charset=utf-8" }));
      return new Response(graph, { headers });
    }

    const res = await env.ASSETS.fetch(request);
    const type = res.headers.get("Content-Type") ?? "";
    if (type.startsWith("text/html")) {
      const html = await res.text();
      const headers = securityHeaders(new Headers(res.headers), await hashImportMap(html));
      return new Response(html, { status: res.status, headers });
    }
    // Code and styles hold nothing private; the browser may keep them for an hour.
    return new Response(res.body, {
      status: res.status,
      headers: securityHeaders(new Headers(res.headers), "", "private, max-age=3600"),
    });
  },
} satisfies ExportedHandler<Env>;
