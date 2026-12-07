# Progress: second-brain-infra

## 2026-12-07: delete tool (to the trash)

- brain-core 0.5.0: `delete(note, confirm)` in the MCP server, `/api/delete` and `Brain.delete`;
  `vault.trash_note` moves one indexed note to `.trash/<path>`, commits the removal, reindexes
  and answers with the notes that linked to it. Refuses titles, wildcards, folders, hidden or
  unindexed files, `index.md`, and anything without `confirm=true`. 58 tests passing.
- brain-mcp 0.4.0: `delete` tool; after a delete it drops the note from D1 and refreshes the
  graph in KV right away. Offline: unavailable. Type-check clean, 13 tests passing.
- Thiago approved push and deploy; the vault's CLAUDE.md rule now says to delete only when he
  asks for a specific note, with this tool.
- v0.5.0 tagged and pushed; brain-core deployed at home (`tools/list` shows `delete`),
  brain-mcp redeployed.

## 2026-12-07: galaxy settings panel and note text

- Gear button opens a settings panel: rotation, flight time, comets (count, speed), twinkle,
  nebula spin, timeline length, idle tour, glow (strength, radius, threshold), star size and
  brightness, nebula intensity, background stars, link and suggestion opacity, fixed titles,
  nebula names. Saved in localStorage (`galaxy.settings.v1`), clamped on load, reset button;
  reduced motion still defaults motion to off. Committed on `main` locally, not pushed.
- Note text on click (branch `galaxy-note-content`, local only): `/note?path=…` in the galaxy
  Worker reads the brain-mcp D1 mirror through an optional `DB` binding; small Markdown reader
  that returns data, not HTML; wikilinks jump to the linked star; untrusted banner for `raw/`.
  The preview answers made-up text. Approved (see decisions.md).
- Tests: 10 node + 11 vitest passing, type-check clean.

- Thiago approved option 1. Merged and pushed; `DB` binding (brain-mirror, read only use)
  added to the local wrangler.toml and the galaxy deployed. `/note` without a session
  redirects to the Access login.

**Next step**: Thiago's feedback on the settings and the note panel; copy the galaxy
wrangler.toml with the D1 binding to the private instance repo.

## 2026-12-07: galaxy live (phase 5)

- Thiago approved: Worker with static assets instead of Pages, a new KV namespace, npm install
  in `galaxy/`, publishing. v0.4.0 tagged and pushed; brain-core 0.4.0 deployed at home.
- brain-mcp redeployed with `GRAPH_KV`; the cron filled it on its first run.
- Access self-hosted app (Public DNS) for the galaxy hostname, only Thiago's e-mail, GitHub
  login, Access independent MFA (biometrics / authenticator app, 24 h) on this app only
  (available on the free Zero Trust plan). Then `brain-galaxy` deployed on the custom domain;
  every path redirects to the Access login without a session.
- Fixes found while previewing: preview server path check on Windows, camera overview on view
  switch, softer nebulae and links, bridges list skips journal/inbox/sessions.

- First login worked after enabling the App Launcher (MFA enrolment lives on its Account page).

**Next step**: feedback on the look; UMAP later if PCA is not enough. Phase 6 after that.

## 2026-12-06: galaxy (phase 5, local only, not pushed)

- brain-core 0.4.0: graph.json version 2 with betweenness (bridge notes), creation day
  (frontmatter `created`, else a date in the file name; old indexes are backfilled without
  re-embedding), semantic positions (PCA of note vectors, numpy only) and community
  summaries; `GET /api/graph` behind the Access gate. 45 tests passing.
- brain-mcp: optional `GRAPH_KV` binding; the cron copies `/api/graph` into it once an hour.
  13 tests passing.
- `galaxy/`: Three.js page (stars by PageRank, nebulae by community, comets on links, inbox
  arrivals, timeline of growth, link/meaning views, tour, search, analysis panel) and the
  `brain-galaxy` Worker (static assets, re-checks the Access JWT, strict CSP, no workers.dev).
  Sample graph with made-up notes; layout/analysis tests pass with node:test.
- Proposed (waiting for Thiago): Worker with static assets instead of Pages, a new KV
  namespace, `npm install` in `galaxy/` (three, wrangler, vitest, typescript), PCA now and
  UMAP later.

**Next step**: Thiago's go; then npm install, preview with the sample, Cloudflare resources,
deploy brain-core 0.4.0 at home, Access app for the galaxy hostname.

## 2026-12-06: phase 4 live

- Cloudflare resources created, tunnel up, Worker deployed on a custom domain,
  connector added in the Claude app; login, search and read verified end to end.
- v0.3.1: tunnel on in compose; cloudflared runs as PUID.
- v0.3.2: brain-core loads the model at startup (the first search after a restart took
  ~10 s and the Worker gave up at 3 s, answering from D1); Worker home timeout 10 s.

- Offline fallback verified: with cloudflared stopped, search answered from D1 and capture
  queued; after restarting it, the cron delivered the capture within 4 minutes.

**Next step**: phase 4 done; WARP and monitoring still deferred.

## 2026-12-06: Cloudflare code (phase 4, local only, not pushed)

- brain-core 0.3.0: `/api` JSON API for the Worker (six tools, `/api/mirror` pages of
  changed notes, `/api/paths`, `/api/health`) behind a Cloudflare Access JWT check
  (`access.py`); `/api` off without Access settings; `/mcp` refuses requests that came
  through Cloudflare. 42 tests passing.
- `worker/`: brain-mcp (TypeScript). OAuth by workers-oauth-provider with login through
  an Access for SaaS (OIDC) app, redirect URI allowlist, e-mail allowlist; tools call
  home with a service token, D1 fallback (FTS5 search, read, capture queue); cron
  delivers the queue and refreshes the mirror. `schema.sql`, `wrangler.toml.example`,
  unit tests for the login and query helpers (10 passing), type-check clean, bundle
  272 KiB gzip (`wrangler deploy --dry-run`). `.npmrc` with legacy-peer-deps (agents has
  many optional peers; npm's resolver crashed on them).
- `deploy/`: `cloudflared` service under the `tunnel` profile, Access env vars for brain-core.
- Changes to the plan in `decisions.md` (Worker OAuth instead of Access Managed OAuth,
  Worker pulls the mirror, `brain-api` hostname).

**Next step**: Thiago's go on the auth design and the login provider; then npm install,
type-check and tests; create the Cloudflare resources; deploy home and Worker; connector.

## 2026-12-06: home server deploy (phase 3)

- `brain-core serve`: MCP over Streamable HTTP, DNS rebinding protection (localhost plus `SECOND_BRAIN_ALLOWED_HOSTS`), indexes the vault and loads the model before accepting calls. Version 0.2.0.
- `brain-core/Dockerfile` (python 3.12 slim, uv, CPU torch, git, git-crypt, ssh) and `vault-sync` script.
- `deploy/docker-compose.yml`: brain-core (localhost port, memory/CPU caps), vault-sync (git commit/pull/push), backup (restic into a dedicated folder).
- 27 tests passing.
- v0.2.1: passwd entry for uid 1000 in the image (ssh refuses unknown uids). v0.2.2: the backup service runs plain restic when given arguments.
- Deployed on the home server (instance config in a private repo): search over an SSH tunnel ~10 s cold (model load), ~0.2 s warm; capture/checkpoint commit on the server and vault-sync pushes them; restic restore test matched the vault.

**Next step**: phase 4 (Cloudflare Tunnel, Access, Worker brain-mcp). Add the tunnel hostname to `SECOND_BRAIN_ALLOWED_HOSTS`.

## 2026-12-06: brain-core local (phase 2)

- Repository structure (`brain-core/`, `deploy/`, `worker/`, `galaxy/`, `docs/`), MIT license, gitleaks pre-commit, `.env.example`.
- `brain-core` (Python, uv): incremental indexer with chunking by headings; SQLite FTS5 + sqlite-vec; bge-m3 on CPU; hybrid search with RRF and a minimum similarity for vector hits; link graph (networkx, Louvain, PageRank), semantic suggestions and `graph.json` export; `## Facts` parser and table; reading restricted to Markdown inside the vault, with untrusted notes flagged; `capture` and `checkpoint` writing and committing only their own file; JSON log per tool call.
- MCP server on stdio (MCP Python SDK 2.x, `MCPServer`) with the six tools, compact JSON answers, `--read-only` mode.
- 26 automated tests (parsing, incremental index, search, read safety, facts, graph, writes with commit, logs, MCP tool list and call).
- Measured bge-m3 on 4 CPU threads to match the home server: ~1.9 GB RAM, ~0.5 s/chunk, ~0.1 s/query (see `decisions.md`).
- Indexed the personal vault and checked searches in Portuguese; registered the server in Claude Code (user scope) as `second-brain`.
- Published at `github.com/thiagofmiranda/second-brain-infra` (public, MIT) and added as a submodule of `second-brain`.

**Next step**: phase 3 (docker-compose on the home server, with a memory limit for brain-core).
