# worker: brain-mcp

Remote MCP server (Streamable HTTP at `https://mcp.<domain>/mcp`) for the Claude
app (web, desktop, mobile) and Claude Code, on the Cloudflare free plan.

```
Claude ──OAuth──► brain-mcp (Worker) ──login──► Cloudflare Access (IdP with MFA, your e-mail only)
                      │
                      ├── tools ──► brain-api.<domain> ──Tunnel──► brain-core /api  (Access service token,
                      │                                                         JWT checked again at home)
                      └── home offline ──► D1: text search + read on the mirror, capture queue
cron (10 min): queued captures → home inbox; changed notes → D1 mirror
```

## Why the Worker runs its own OAuth

Cloudflare Access "Managed OAuth" would be simpler, but the Claude app's
connectors fail against it (claude-ai-mcp issue 410, still reported in 2026-12).
So the Worker is the OAuth server (`@cloudflare/workers-oauth-provider`: dynamic
client registration, PKCE, resource indicators) and sends the login to Access as
an OIDC app ("Access for SaaS"). Access still decides who gets in.

Extra guards in `src/login.ts`: redirect URIs only from `ALLOWED_REDIRECTS`,
login state bound to the browser by a signed cookie, PKCE and nonce on the Access
leg, full `id_token` check (signature, issuer, audience, expiry, nonce), and a
grant only for `ALLOWED_EMAILS`.

## Tools when home is offline

| Tool | Home online | Home offline |
|---|---|---|
| `search` | hybrid search (bge-m3 + FTS5) | FTS5 over the D1 mirror |
| `read` | the vault | the D1 mirror (minutes old) |
| `capture` | vault inbox + commit | D1 queue, delivered by the cron |
| `delete` | `.trash/` + commit, then drops the note from D1 and refreshes the graph | unavailable, says so |
| `neighbors`, `facts`, `checkpoint` | home | unavailable, says so |

The mirror holds plain note text in D1 (the vault on GitHub is encrypted with
git-crypt; D1 is not). Keep the database private to the account.

## Setup

1. Cloudflare Zero Trust:
   - Tunnel (remotely managed). Public hostname `brain-api.<domain>`, path `^/api/`,
     service `http://brain-core:8710`, with "Protect with Access" on.
   - Service token for the Worker. Access app for `brain-api.<domain>` with a
     **Service Auth** policy that allows only that token. Note the app's AUD tag.
   - Identity provider with MFA (e.g. GitHub). Access for SaaS app, OIDC, redirect
     URL `https://mcp.<domain>/callback`, policy: your e-mail only.
2. Home (`deploy/`): `SECOND_BRAIN_ACCESS_TEAM_DOMAIN`, `SECOND_BRAIN_ACCESS_AUD`,
   `SECOND_BRAIN_ACCESS_CLIENT_ID` (the service token's client id), the tunnel token in
   `$KEYS_DIR/tunnel_token`, and `COMPOSE_PROFILES=tunnel`.
3. Worker:
   ```
   npm install
   npx wrangler kv namespace create OAUTH_KV
   npx wrangler d1 create brain-mirror
   cp wrangler.toml.example wrangler.toml   # fill in IDs and domain
   npm run db:init
   npx wrangler secret put ...              # see wrangler.toml.example
   npm run deploy
   ```
4. Claude app: Settings → Connectors → Add custom connector → `https://mcp.<domain>/mcp`.
   Claude Code: `claude mcp add --transport http brain https://mcp.<domain>/mcp`.

## Develop

`npm test` (login and query helpers), `npm run typecheck`.
