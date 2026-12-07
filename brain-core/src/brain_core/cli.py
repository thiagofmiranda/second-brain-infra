"""Command line: brain-core [--vault NAME | --vault-path DIR] <command> ..."""

from __future__ import annotations

import argparse
import json
import sys

from .config import load_settings


def _print(data) -> None:
    if isinstance(data, str):
        print(data)
    else:
        print(json.dumps(data, ensure_ascii=False, indent=2))


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    ap = argparse.ArgumentParser(prog="brain-core", description=__doc__)
    ap.add_argument("--vault", help="vault name from ~/.claude/second-brain.json (default: its 'default')")
    ap.add_argument("--vault-path", help="vault folder, instead of a name from the config")
    ap.add_argument("--embedder", help="model name or alias (bge-m3, e5-small, e5-base) or 'none'")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("index", help="update the index (only changed notes)")
    p = sub.add_parser("search", help="hybrid search")
    p.add_argument("query")
    p.add_argument("-n", "--limit", type=int, default=5)
    p = sub.add_parser("read", help="read a note")
    p.add_argument("note")
    p.add_argument("--max-chars", type=int, default=6000)
    p = sub.add_parser("neighbors", help="links and semantic suggestions of a note")
    p.add_argument("note")
    p = sub.add_parser("facts", help="dated facts about an entity")
    p.add_argument("entity")
    p.add_argument("--since")
    p.add_argument("--until")
    sub.add_parser("graph", help="export graph.json")
    p = sub.add_parser("mcp", help="run the MCP server on stdio")
    p.add_argument("--read-only", action="store_true", help="no capture, checkpoint or delete tools")
    p = sub.add_parser("serve", help="run the MCP server over Streamable HTTP (long running)")
    p.add_argument("--host", default="127.0.0.1", help="bind address (0.0.0.0 inside a container)")
    p.add_argument("--port", type=int, default=8710)
    p.add_argument("--read-only", action="store_true", help="no capture, checkpoint or delete tools")
    sub.add_parser("status", help="settings and index size")

    args = ap.parse_args(argv)
    try:
        settings = load_settings(args.vault, args.vault_path)
    except ValueError as e:
        print(f"brain-core: {e}", file=sys.stderr)
        return 2
    if args.embedder:
        from dataclasses import replace

        settings = replace(settings, embedder=args.embedder)

    from .service import Brain

    brain = Brain(settings)

    if args.cmd == "mcp":
        from .server import build_server

        build_server(brain, read_only=args.read_only).run("stdio")
        return 0
    if args.cmd == "serve":
        from .server import serve_http

        serve_http(brain, args.host, args.port, read_only=args.read_only)
        return 0
    if args.cmd == "index":
        _print(brain.sync(force=True))
    elif args.cmd == "search":
        _print(brain.search(args.query, args.limit))
    elif args.cmd == "read":
        _print(brain.read(args.note, args.max_chars))
    elif args.cmd == "neighbors":
        _print(brain.neighbors(args.note))
    elif args.cmd == "facts":
        _print(brain.facts(args.entity, args.since, args.until))
    elif args.cmd == "graph":
        _print(brain.export_graph())
    elif args.cmd == "status":
        s = brain.store
        _print({
            "vault": str(settings.vault),
            "index": str(settings.index_path),
            "embedder": settings.embedder,
            "vectors": s.get_meta("embed_model") if s.has_vectors() else None,
            "notes": s.db.execute("SELECT count(*) FROM notes").fetchone()[0],
            "chunks": s.db.execute("SELECT count(*) FROM chunks").fetchone()[0],
            "facts": s.db.execute("SELECT count(*) FROM facts").fetchone()[0],
        })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
