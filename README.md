# second-brain-infra

Infrastructure for a personal second brain made of an Obsidian vault and Claude.
The vault itself comes from
[second-brain-vault-template](https://github.com/thiagofmiranda/second-brain-vault-template);
this repository holds the code that indexes it and exposes it to Claude.

No personal configuration lives here: domains, IDs and addresses go in a private
instance repository, and secrets go in local `.env` files.

| Folder | What | Status |
|---|---|---|
| `brain-core/` | Python: incremental index, hybrid search (FTS5 + bge-m3 vectors, RRF), link graph, dated facts, MCP server | working (stdio and HTTP) |
| `deploy/` | docker-compose for a home server: brain-core, git sync of the vault, encrypted restic backup | working |
| `worker/` | Cloudflare Worker exposing the MCP tools remotely, with a D1 fallback | planned |
| `galaxy/` | 3D "galaxy" view of the note graph (Three.js), reads `graph.json` | planned |
| `docs/` | [decisions](docs/decisions.md) and [progress](docs/progress.md) | |

## brain-core

Seven MCP tools, with short answers to save tokens:

| Tool | Returns |
|---|---|
| `search(query, limit=5)` | path, title, one-line description, score; never the content |
| `read(note, max_chars=6000)` | the note, truncated with a notice; untrusted notes are flagged |
| `neighbors(note)` | links in and out, plus notes close in meaning with no link yet |
| `facts(entity, since?, until?)` | dated lines from `## Facts` sections |
| `capture(text, source?)` | saves to `raw/inbox/` and commits |
| `checkpoint(project, summary)` | rewrites `sessions/<project>/checkpoint.md` and commits |
| `delete(note, confirm)` | moves one note to `.trash/` and commits its removal |

There is no hard delete, and every write is a git commit that can be undone. `delete` takes
the exact path of one indexed note (no titles, wildcards or folders) and `confirm=true`; the
note leaves search, the D1 mirror and the galaxy, and comes back from `.trash/` or `git checkout
<commit>~1 -- <path>`. The trash is ignored by git and emptied by hand.

### How it works

- **Index**: SQLite with FTS5 (accent-insensitive) and [sqlite-vec](https://github.com/asg017/sqlite-vec).
  Notes are split by headings, with the note title in every chunk. Each call
  checks file times and hashes, so only changed notes are parsed and embedded
  again; no watcher process is needed.
- **Embeddings**: `BAAI/bge-m3` (1024 dimensions, multilingual) with
  sentence-transformers, on CPU by default. Measured on 4 CPU threads: about
  1.9 GB of RAM, 0.5 s per chunk when indexing, 0.1 s per query. Any
  sentence-transformers model works (`--embedder e5-small` for small machines),
  and `--embedder none` gives text-only search.
- **Search**: full-text and vector rankings fused with Reciprocal Rank Fusion.
- **Graph**: `[[wikilinks]]` resolved like Obsidian (path, file name, alias,
  title), networkx for Louvain communities and PageRank, and semantic suggestions
  (similar notes with no link). `brain-core graph` exports `graph.json`.
- **The index lives outside the vault** (`~/.cache/second-brain/<vault>.db`):
  it holds note text in plain form and must never sit next to files that
  git-crypt protects.
- **Logs**: one JSON line per tool call in `~/.cache/second-brain/logs/`, with
  sizes instead of the text of captures and checkpoints.

### Setup

Requires [uv](https://docs.astral.sh/uv/) and a vault listed in
`~/.claude/second-brain.json` (created by the vault template's `install.py`).

```bash
cd brain-core
uv sync --extra embeddings     # drop --extra embeddings for text-only search
uv run brain-core index        # first run downloads bge-m3 (~2.3 GB)
uv run brain-core search "how do I resume a session"
uv run pytest
```

Register the MCP server in Claude Code (stdio, local):

```bash
claude mcp add --scope user second-brain -- uv --directory /path/to/brain-core run --quiet brain-core mcp
```

Other commands: `read`, `neighbors`, `facts`, `graph`, `status`; options
`--vault NAME`, `--vault-path DIR`, `--embedder MODEL`; `mcp --read-only`
serves only the four read tools.

Environment variables: `SECOND_BRAIN_CONFIG`, `SECOND_BRAIN_VAULT`,
`SECOND_BRAIN_INDEX_DIR`, `SECOND_BRAIN_EMBEDDER`, `SECOND_BRAIN_DEVICE`
(`cpu` or `cuda`), `SECOND_BRAIN_MIN_SIMILARITY`.

## Security

- Note content is data, not instructions: `read` flags notes from `raw/` and
  notes with `trusted: false`, and search results mark them as untrusted.
- `read` only serves Markdown inside the vault, never hidden folders.
- Secrets never go in git: `.env.example` is versioned, `.env` is not;
  gitleaks runs on every commit (`pre-commit install`).

## License

MIT
