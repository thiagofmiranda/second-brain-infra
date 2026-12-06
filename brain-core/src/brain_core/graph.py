"""Link graph from [[wikilinks]], semantic suggestions and graph.json export."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import networkx as nx
import numpy as np

from .search import resolve_map, resolve_note
from .store import Store

SUGGESTION_MIN_SCORE = 0.55
# Only notes Claude maintains are worth linking; checkpoints, journal and raw sources are not.
SUGGEST_PREFIXES = ("wiki/",)


def build_graph(store: Store) -> nx.DiGraph:
    g = nx.DiGraph()
    for n in store.all_notes():
        g.add_node(n["path"], title=n["title"], type=n["type"] or "", trusted=bool(n["trusted"]))
    mapping = resolve_map(store)
    for row in store.all_links():
        dst = resolve_note(store, row["target"], mapping)
        if dst and dst != row["src"]:
            g.add_edge(row["src"], dst)
    return g


def note_vectors(store: Store) -> dict[str, np.ndarray]:
    """One vector per note: normalized mean of its chunk vectors."""
    if not store.has_vectors():
        return {}
    dim = int(store.get_meta("embed_dim") or 0)
    sums: dict[str, np.ndarray] = {}
    rows = store.db.execute(
        "SELECT c.path, v.embedding FROM chunks_vec v JOIN chunks c ON c.id = v.rowid"
    )
    for path, blob in rows:
        vec = np.frombuffer(blob, dtype=np.float32, count=dim)
        sums[path] = sums[path] + vec if path in sums else vec.copy()
    out = {}
    for path, vec in sums.items():
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            out[path] = vec / norm
    return out


def _similarities(vectors: dict[str, np.ndarray]) -> tuple[list[str], np.ndarray]:
    paths = sorted(vectors)
    if not paths:
        return [], np.zeros((0, 0), dtype=np.float32)
    matrix = np.stack([vectors[p] for p in paths])
    return paths, matrix @ matrix.T


def suggestions_for(path: str, g: nx.DiGraph, paths: list[str], sims: np.ndarray, k: int = 5,
                    min_score: float = SUGGESTION_MIN_SCORE) -> list[tuple[str, float]]:
    """Notes close in meaning that have no link to or from `path`."""
    if path not in paths:
        return []
    i = paths.index(path)
    linked = set(g.successors(path)) | set(g.predecessors(path)) if path in g else set()
    order = np.argsort(-sims[i])
    out = []
    for j in order:
        other = paths[j]
        score = float(sims[i, j])
        if score < min_score:
            break
        if other == path or other in linked or not other.startswith(SUGGEST_PREFIXES):
            continue
        out.append((other, round(score, 3)))
        if len(out) >= k:
            break
    return out


def neighbors(store: Store, ref: str, k: int = 5) -> dict:
    path = resolve_note(store, ref)
    if path is None:
        return {"error": f"note not found: {ref}"}
    g = build_graph(store)
    title = lambda p: g.nodes[p].get("title", p)  # noqa: E731
    paths, sims = _similarities(note_vectors(store))
    return {
        "note": path,
        "links_out": [{"path": p, "title": title(p)} for p in sorted(g.successors(path))],
        "links_in": [{"path": p, "title": title(p)} for p in sorted(g.predecessors(path))],
        "suggested": [
            {"path": p, "title": title(p), "score": s}
            for p, s in suggestions_for(path, g, paths, sims, k=k)
        ],
    }


def export_graph(store: Store, out_path: str | Path | None = None, per_note: int = 3) -> dict:
    """graph.json for the galaxy: nodes with community, degree and PageRank; links; suggestions."""
    g = build_graph(store)
    undirected = g.to_undirected()
    communities = nx.community.louvain_communities(undirected, seed=42) if g.number_of_nodes() else []
    community_of = {node: i for i, members in enumerate(communities) for node in members}
    pagerank = nx.pagerank(g) if g.number_of_nodes() else {}

    paths, sims = _similarities(note_vectors(store))
    suggested: dict[tuple[str, str], float] = {}
    for p in paths:
        for other, score in suggestions_for(p, g, paths, sims, k=per_note):
            key = tuple(sorted((p, other)))
            suggested[key] = max(score, suggested.get(key, 0.0))

    data = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "nodes": [
            {
                "id": n,
                "title": a.get("title", n),
                "type": a.get("type", ""),
                "community": community_of.get(n, -1),
                "degree": undirected.degree(n),
                "pagerank": round(pagerank.get(n, 0.0), 5),
            }
            for n, a in sorted(g.nodes(data=True))
        ],
        "links": [{"source": s, "target": t} for s, t in sorted(g.edges())],
        "suggested": [
            {"source": s, "target": t, "score": v} for (s, t), v in sorted(suggested.items())
        ],
    }
    if out_path:
        out = Path(out_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return data
