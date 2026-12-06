/**
 * brain-mcp: remote MCP server (Streamable HTTP at /mcp) for the second brain.
 *
 * - OAuth for MCP clients by workers-oauth-provider (dynamic client registration,
 *   PKCE, resource indicators), login delegated to Cloudflare Access (login.ts).
 * - Tools call brain-core at home through the Cloudflare Tunnel with an Access
 *   service token, and fall back to the D1 mirror when home is offline (tools.ts).
 * - A cron job delivers captures queued in D1 and refreshes the mirror (mirror.ts).
 */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import type { Env } from "./env";
import { handleLogin } from "./login";
import { scheduled } from "./mirror";
import { createServer } from "./tools";

const apiHandler = {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // Stateless: a fresh MCP server per request, no Durable Object.
    return createMcpHandler(() => createServer(env))(request, env, ctx);
  },
};

function provider(env: Env) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler,
    defaultHandler: { fetch: (req, e) => handleLogin(req, e as Env) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    resourceMetadata: { resource: env.MCP_RESOURCE },
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 24 * 3600,
  });
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return provider(env).fetch(request, env, ctx);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduled(env));
  },
} satisfies ExportedHandler<Env>;
