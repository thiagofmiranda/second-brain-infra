"""Hybrid search (FTS5 + vectors fused with RRF), note resolution and facts."""

from __future__ import annotations

import json
import os
import re
from pathlib import PurePosixPath

from .embed import Embedder
from .store import Store

RRF_K = 60
POOL = 40
# Vector hits below this cosine similarity are dropped, so a query with no real
# match does not return the nearest unrelated notes. Tune per model.
MIN_SIMILARITY = float(os.environ.get("SECOND_BRAIN_MIN_SIMILARITY", "0.35"))


def fts_query(text: str) -> str | None:
    tokens = re.findall(r"\w+", text.lower())
    return " OR ".join(f'"{t}"' for t in tokens) if tokens else None


def _ranked_notes(rows) -> list[tuple[str, str]]:
    """Keeps the best chunk of each note, in rank order: [(path, heading)]."""
    seen: dict[str, str] = {}
    for row in rows:
        seen.setdefault(row["path"], row["heading"] or "")
    return list(seen.items())


def search(store: Store, query: str, limit: int = 5, embedder: Embedder | None = None) -> list[dict]:
    limit = max(1, min(int(limit), 20))
    lists: list[list[tuple[str, str]]] = []

    q = fts_query(query)
    if q:
        rows = store.db.execute(
            "SELECT c.path, c.heading FROM chunks_fts f JOIN chunks c ON c.id = f.rowid"
            " WHERE chunks_fts MATCH ? ORDER BY bm25(chunks_fts, 5.0, 2.0, 1.0) LIMIT ?",
            (q, POOL),
        ).fetchall()
        lists.append(_ranked_notes(rows))

    if embedder is not None and store.vector_model_matches(embedder.name):
        import sqlite_vec

        vector = embedder.encode([query], kind="query")[0]
        rows = store.db.execute(
            "SELECT c.path, c.heading FROM ("
            "  SELECT rowid, distance FROM chunks_vec WHERE embedding MATCH ? AND k = ?"
            ") v JOIN chunks c ON c.id = v.rowid WHERE v.distance <= ? ORDER BY v.distance",
            (sqlite_vec.serialize_float32(vector), POOL, 1.0 - MIN_SIMILARITY),
        ).fetchall()
        lists.append(_ranked_notes(rows))

    scores: dict[str, float] = {}
    sections: dict[str, str] = {}
    for ranked in lists:
        for rank, (path, heading) in enumerate(ranked):
            scores[path] = scores.get(path, 0.0) + 1.0 / (RRF_K + rank + 1)
            sections.setdefault(path, heading)

    results = []
    for path in sorted(scores, key=scores.get, reverse=True)[:limit]:
        note = store.note(path)
        if note is None:
            continue
        item = {
            "path": path,
            "title": note["title"],
            "description": note["description"],
            "score": round(scores[path], 4),
        }
        if sections.get(path):
            item["section"] = sections[path]
        if not note["trusted"]:
            item["untrusted"] = True
        results.append(item)
    return results


def resolve_map(store: Store) -> dict[str, str]:
    """Lowercase key -> note path. Priority: path, file name, alias, title."""
    notes = store.all_notes()
    mapping: dict[str, str] = {}
    layers: list[list[tuple[str, str]]] = [[], [], [], []]
    for n in notes:
        path = n["path"]
        layers[0].append((path[:-3].lower(), path))
        layers[0].append((path.lower(), path))
        layers[1].append((PurePosixPath(path).stem.lower(), path))
        layers[2].extend((a.lower(), path) for a in json.loads(n["aliases"] or "[]"))
        layers[3].append(((n["title"] or "").lower(), path))
    for layer in layers:
        for key, path in layer:
            if key:
                mapping.setdefault(key, path)
    return mapping


def resolve_note(store: Store, ref: str, mapping: dict[str, str] | None = None) -> str | None:
    ref = ref.strip().strip("[]").split("|")[0].split("#")[0].strip().replace("\\", "/")
    if not ref:
        return None
    mapping = mapping or resolve_map(store)
    return mapping.get(ref.lower()) or mapping.get(ref.lower().removesuffix(".md"))


def facts(store: Store, entity: str, since: str | None = None, until: str | None = None,
          limit: int = 50) -> list[dict]:
    """Dated facts from the note named `entity` plus facts that mention it."""
    path = resolve_note(store, entity)
    clauses, params = [], []
    term = f"%{entity.strip().lower()}%"
    if path:
        clauses.append("(f.path = ? OR lower(f.text) LIKE ?)")
        params += [path, term]
    else:
        clauses.append("lower(f.text) LIKE ?")
        params.append(term)
    if since:
        clauses.append("f.date >= ?")
        params.append(since)
    if until:
        clauses.append("f.date <= ?")
        params.append(until)
    rows = store.db.execute(
        f"SELECT f.date, f.path, f.text FROM facts f WHERE {' AND '.join(clauses)}"
        " ORDER BY f.date DESC, f.path LIMIT ?",
        (*params, max(1, min(int(limit), 200))),
    ).fetchall()
    return [{"date": r["date"], "note": r["path"], "fact": r["text"]} for r in rows]
