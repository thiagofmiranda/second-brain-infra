# Decisions

Short records of choices and why, newest first.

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
