"""JSON API for the Cloudflare Worker (brain-mcp), served next to /mcp.

Every route sits under /api and is guarded by `access.AccessGate`: only requests
that passed Cloudflare Access with the Worker's service token reach it.

    GET  /api/health                 liveness, index size
    POST /api/search|read|neighbors|facts|capture|checkpoint   the six tools
    GET  /api/mirror?after=&limit=   changed notes for the D1 mirror, oldest first
    GET  /api/paths                  every indexed note path (to drop deleted ones)
    GET  /api/graph                  graph.json for the galaxy (titles, links, analyses; no note text)
"""

from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .service import Brain
from .vault import VaultError

MAX_TEXT = 20_000  # captures and checkpoints
MIRROR_MAX_CHARS = 100_000  # per note copied to D1


def _int(value, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(int(value), high))
    except (TypeError, ValueError):
        return default


def _str(body: dict, key: str, required: bool = True, max_len: int = 1000) -> str | None:
    value = body.get(key)
    if value is None or value == "":
        if required:
            raise VaultError(f"missing '{key}'")
        return None
    if not isinstance(value, str):
        raise VaultError(f"'{key}' must be a string")
    if len(value) > max_len:
        raise VaultError(f"'{key}' is too long ({len(value)} > {max_len} chars)")
    return value


def mirror_page(brain: Brain, after: str | None, limit: int) -> dict:
    """Notes changed after the cursor `<mtime>|<path>`, in (mtime, path) order,
    with their text. `next` is the cursor for the following page."""
    brain.sync()
    mtime, path = 0.0, ""
    if after:
        m, _, p = after.partition("|")
        mtime, path = float(m or 0), p
    with brain._lock:
        rows = brain.store.db.execute(
            "SELECT path, title, description, trusted, mtime FROM notes "
            "WHERE mtime > ? OR (mtime = ? AND path > ?) ORDER BY mtime, path LIMIT ?",
            (mtime, mtime, path, limit),
        ).fetchall()
    root = brain.settings.vault.resolve()
    notes = []
    for r in rows:
        try:
            text = (root / r["path"]).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue  # deleted since the last scan; /api/paths drops it from D1
        untrusted = r["path"].startswith("raw/") or not r["trusted"]
        notes.append({
            "path": r["path"], "title": r["title"] or "", "description": r["description"] or "",
            "trusted": not untrusted, "mtime": r["mtime"], "content": text[:MIRROR_MAX_CHARS],
        })
    nxt = f"{rows[-1]['mtime']!r}|{rows[-1]['path']}" if rows else after
    return {"notes": notes, "next": nxt, "done": len(rows) < limit}


def routes(brain: Brain, read_only: bool = False) -> list[Route]:
    def tool(fn):
        async def endpoint(request: Request) -> JSONResponse:
            try:
                body = await request.json()
            except Exception:
                return JSONResponse({"error": "body must be JSON"}, status_code=400)
            if not isinstance(body, dict):
                return JSONResponse({"error": "body must be a JSON object"}, status_code=400)
            try:
                return JSONResponse({"result": await run_in_threadpool(fn, body)})
            except VaultError as e:
                return JSONResponse({"error": str(e)}, status_code=400)
        return endpoint

    def search(b):
        return brain.search(_str(b, "query"), _int(b.get("limit"), 5, 1, 20))

    def read(b):
        return brain.read(_str(b, "note"), _int(b.get("max_chars"), 6000, 50, 50_000))

    def neighbors(b):
        return brain.neighbors(_str(b, "note"))

    def facts(b):
        return brain.facts(_str(b, "entity"), _str(b, "since", False, 10), _str(b, "until", False, 10))

    def capture(b):
        return brain.capture(_str(b, "text", max_len=MAX_TEXT), _str(b, "source", False, 200))

    def checkpoint(b):
        return brain.checkpoint(_str(b, "project", max_len=100), _str(b, "summary", max_len=MAX_TEXT))

    async def health(request: Request) -> JSONResponse:
        notes = brain.store.db.execute("SELECT count(*) FROM notes").fetchone()[0]
        return JSONResponse({"ok": True, "notes": notes})

    async def mirror(request: Request) -> JSONResponse:
        q = request.query_params
        try:
            page = await run_in_threadpool(mirror_page, brain, q.get("after"), _int(q.get("limit"), 50, 1, 200))
        except ValueError:
            return JSONResponse({"error": "bad cursor"}, status_code=400)
        return JSONResponse(page)

    async def paths(request: Request) -> JSONResponse:
        await run_in_threadpool(brain.sync)
        with brain._lock:
            rows = brain.store.db.execute("SELECT path FROM notes ORDER BY path").fetchall()
        return JSONResponse({"paths": [r["path"] for r in rows]})

    async def graph_json(request: Request) -> JSONResponse:
        return JSONResponse(await run_in_threadpool(brain.graph_data))

    async def graph_json(request: Request) -> JSONResponse:
        return JSONResponse(await run_in_threadpool(brain.graph_data))

    tools = {"search": search, "read": read, "neighbors": neighbors, "facts": facts}
    if not read_only:
        tools |= {"capture": capture, "checkpoint": checkpoint}
    return [
        Route("/api/health", health, methods=["GET"]),
        Route("/api/mirror", mirror, methods=["GET"]),
        Route("/api/paths", paths, methods=["GET"]),
        Route("/api/graph", graph_json, methods=["GET"]),
        *[Route(f"/api/{name}", tool(fn), methods=["POST"]) for name, fn in tools.items()],
    ]
