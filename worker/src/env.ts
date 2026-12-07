import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/** Bindings and settings. Secrets are set with `wrangler secret put`, never in git. */
export interface Env {
  // Bindings
  OAUTH_KV: KVNamespace; // OAuth clients, grants, tokens and login state
  DB: D1Database; // mirror of the vault + capture queue (schema.sql)
  GRAPH_KV?: KVNamespace; // optional: latest graph.json for the galaxy Worker, refreshed hourly
  OAUTH_PROVIDER: OAuthHelpers; // injected by OAuthProvider

  // Plain settings (wrangler.toml [vars])
  HOME_URL: string; // brain-core through the tunnel, e.g. https://brain-api.example.com
  MCP_RESOURCE: string; // this server's MCP URL, e.g. https://mcp.example.com/mcp
  ALLOWED_EMAILS: string; // comma separated; everyone else is refused after login
  ALLOWED_REDIRECTS: string; // comma separated OAuth redirect URIs; "*" at the end = prefix
  HOME_TIMEOUT_MS?: string; // default 10000

  // Secrets
  HOME_CLIENT_ID: string; // Access service token for brain-api
  HOME_CLIENT_SECRET: string;
  ACCESS_CLIENT_ID: string; // Access for SaaS (OIDC) app used to log in
  ACCESS_CLIENT_SECRET: string;
  ACCESS_ISSUER: string; // https://<team>.cloudflareaccess.com/cdn-cgi/access/sso/oidc/<client id>
  COOKIE_SECRET: string; // random, 32+ bytes; signs the login state
}

/** What a granted token carries into each MCP call. */
export interface Props extends Record<string, unknown> {
  email: string;
}

export const list = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
