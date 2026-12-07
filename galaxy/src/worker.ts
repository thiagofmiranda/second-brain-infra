/**
 * brain-galaxy: serves the galaxy page and the latest graph.json, only to the allowed
 * e-mail behind Cloudflare Access. graph.json comes from GRAPH_KV, which the brain-mcp
 * cron fills from home once an hour; this Worker never talks to home.
 */
import { accessKeys, verifyAccessJwt } from "./access";

export interface Env {
  ASSETS: Fetcher;
  GRAPH_KV: KVNamespace;
  ACCESS_TEAM_DOMAIN: string; // myteam.cloudflareaccess.com
  ACCESS_AUD: string; // AUD tag of the galaxy's Access application
  ALLOWED_EMAILS: string; // comma separated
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
