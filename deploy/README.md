# deploy

docker-compose for a home server. Copy `.env.example` to `.env`, fill in the paths, then
`docker compose up -d --build` from this folder.

| Service | What |
|---|---|
| `brain-core` | MCP over Streamable HTTP at `http://127.0.0.1:${BRAIN_PORT}/mcp`, localhost only (no authentication of its own; it refuses requests that came through Cloudflare). `/api` serves the Cloudflare Worker and is on only when `SECOND_BRAIN_ACCESS_*` are set: every call needs a valid Cloudflare Access JWT. Memory and CPU are capped (`BRAIN_MEM_LIMIT`, `BRAIN_CPUS`). The first start downloads bge-m3 (~2.3 GB) into `DATA_DIR/models` and indexes the vault. |
| `vault-sync` | Every `VAULT_SYNC_INTERVAL` seconds: commit local changes, `git pull --rebase`, `git push`. Uses `KEYS_DIR/deploy_key` (a deploy key with write access to the vault repo only) and `KEYS_DIR/known_hosts`. |
| `cloudflared` | Cloudflare Tunnel, only with `COMPOSE_PROFILES=tunnel`. Outbound connections only; token in `KEYS_DIR/tunnel_token` (only that file is mounted). See `worker/README.md` for the Cloudflare side. |
| `backup` | restic, encrypted with `KEYS_DIR/restic_password`, into `BACKUP_DIR`. Only that folder is mounted, and the vault is mounted read-only. Keeps 7 daily, 4 weekly and 12 monthly snapshots. |

Before the first start, `VAULT_DIR` must be a clone of the vault, unlocked with
`git-crypt unlock` if it is encrypted (git-crypt is in the image:
`docker compose run --rm vault-sync git-crypt unlock /keys/vault.key`).

Restore test (with arguments the backup service runs plain restic):
`docker compose run --rm backup snapshots`, then
`docker compose run --rm -v /tmp/restore:/restore backup restore latest --target /restore`
and compare `/tmp/restore/source/vault` with the vault.

To reach brain-core from another machine without opening ports, use an SSH tunnel:
`ssh -N -L 8710:127.0.0.1:8710 user@server`.
