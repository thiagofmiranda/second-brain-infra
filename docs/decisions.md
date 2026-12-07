# Decisions

Short records of choices and why, newest first.

## 2026-12-07: note text in the galaxy from the D1 mirror

Showing a note's text on click breaks "graph only" in the galaxy. Options: read the D1 mirror
that brain-mcp already keeps (plain text, for the offline fallback); fetch from home through the
tunnel (needs a service token in the galaxy and fails with home offline); or copy text into KV
(a third copy, heavy graph.json). The D1 binding adds no new copy and no secret, and stays
behind Access with MFA, which is stricter than the connector's login. The page builds DOM text
only, flags `raw/` notes and gets `no-store` answers. Approved by Thiago and deployed.

## 2026-12-07: galaxy on a Worker with static assets, graph through KV

The plan said Cloudflare Pages. Pages always adds a `*.pages.dev` address that sits outside
Access unless protected separately; a Worker can live only on the custom domain
(`workers_dev = false`, no preview URLs). The Worker also checks the Access JWT itself.
graph.json reaches it through a KV namespace that the brain-mcp cron fills hourly from
`/api/graph`, so the galaxy needs no secret, never talks to home and works with home offline.

## 2026-12-07: semantic map by PCA, not UMAP

PCA of the note vectors needs only numpy; UMAP (umap-learn, numba) would add ~150 MB to the
image. PCA shows broad themes; revisit if the meaning view is too blurry as the vault grows.

## 2026-12-07: Access independent MFA on the galaxy only

GitHub does not tell Access whether a second factor was used, so the galaxy app requires
Access's own MFA (biometrics or authenticator app). It is not applied globally, so the Claude
connector login is unchanged.

## 2026-12-06: the Worker runs its own OAuth, Access is the identity provider

The plan put Cloudflare Access "Managed OAuth" in front of the MCP hostname. The
Claude app's connectors (web, desktop, mobile) fail against it while Claude Code
works (claude-ai-mcp issue 410, closed without a fix, new reports in 2026-12).
The Worker is the OAuth server instead (`@cloudflare/workers-oauth-provider`) and
sends the login to an Access for SaaS (OIDC) app, as Cloudflare's own
`remote-mcp-cf-access` demo does. Access still decides who gets in. Costs one KV
namespace (free). Status: proposed, waiting for Thiago's go.

## 2026-12-06: brain-core gets a small JSON API behind an Access JWT check

The Worker calls `/api/<tool>` instead of speaking MCP to home: simpler, and the
Worker owns the MCP session. brain-core checks the Access JWT itself (signature,
audience, issuer, expiry, service token id), on top of cloudflared's check, so one
wrong setting in the dashboard does not open the vault. `/api` is off unless
Access is configured, and `/mcp` refuses anything that came through Cloudflare.

## 2026-12-06: the Worker pulls the D1 mirror, home holds no Cloudflare API token

A cron in the Worker (every 10 min) reads changed notes from `/api/mirror` and
delivers queued captures. The plan had brain-core push to D1 with an API token;
pulling keeps that token off the server. Cost: the mirror can be up to ~10
minutes old.

## 2026-12-06: English hostname `brain-api.<domain>`

Instead of `api-interno` from the plan (names in English).

## 2026-12-06: git instead of Syncthing for the vault

Syncing a working tree that has a `.git` folder with Syncthing can corrupt the
repository, and leaving `.git` out makes the laptop clone go stale. The vault is
already a git repository, so the server clone syncs with git (commit, pull
--rebase, push every few minutes) and the laptop does the same (e.g. the Obsidian
Git plugin). One user editing in few places makes conflicts rare.

## 2026-12-06: encrypted backup instead of disk encryption

Encrypting an existing root disk means reinstalling the server. The vault is
encrypted on GitHub (git-crypt) and the local backup is encrypted by restic; the
server disk stays as it is.

## 2026-12-06: brain-core on localhost, no auth of its own

The HTTP server binds to localhost on the host; access goes through an SSH tunnel
now and through Cloudflare Access later. Authentication lives in front of it,
not in it.

## 2026-12-06: bge-m3 in full precision, on CPU

The home server has no GPU and limited free RAM. Measured on 4 CPU threads:
bge-m3 fp32 uses ~1.9 GB of RAM, ~0.5 s per chunk to index and ~0.1 s per
query. PyTorch dynamic int8 quantization used more RAM (~5.8 GB) and changed
the vectors (cosine ~0.93 to fp32), so it was dropped. bge-m3 stays the default
because Cloudflare Workers AI serves the same model (`@cf/baai/bge-m3`), which
keeps a move to Vectorize trivial. `e5-small` is the fallback for small machines.

## 2026-12-06: index outside the vault

The SQLite index stores note text without encryption. Keeping it in
`~/.cache/second-brain/` means it can never be committed next to git-crypt files.

## 2026-12-06: no file watcher and no HTTP API in phase 2

Each tool call scans file times (cheap for a personal vault) and reindexes only
what changed, so there is no daemon to keep alive. The HTTP API comes with the
home server, when there is something to call it.

## 2026-12-06: English tool names

`search`, `read`, `neighbors`, `facts`, `capture`, `checkpoint`, matching the
English vault template (`## Facts`, `raw/inbox/`, `sessions/`).

## 2026-12-06: Louvain communities

Built into networkx; Leiden would need another library for no clear gain at
this size.

## 2026-12-07: delete moves to the trash, one exact note at a time

Thiago asked to delete notes through the connector. `delete(note, confirm)` moves the file to
`.trash/<path>` (Obsidian's own trash folder, already ignored by git, the indexer, `read`, the
D1 mirror and the galaxy) and commits the removal, so it is undone from `.trash/` or git history.
Guard rails against a fuzzy reference or a prompt injection: exact vault-relative path of an
indexed note only (no title lookup, wildcards or folders), `confirm` must be the JSON `true`,
`index.md` is protected, no bulk delete, nothing queued when home is offline. The answer lists
the notes that linked to it. The trash is emptied by hand on the home server.
