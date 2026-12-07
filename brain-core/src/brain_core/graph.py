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


def semantic_layout(vectors: dict[str, np.ndarray], dims: int = 3) -> dict[str, list[float]]:
    """Notes placed by meaning: the first principal components of the note vectors, in [-1, 1].

    PCA keeps the dependency list short; it shows the broad themes, not fine clusters.
    """
    paths = sorted(vectors)
    if len(paths) < 3:
        return {}
    matrix = np.stack([vectors[p] for p in paths]).astype(np.float64)
    matrix -= matrix.mean(axis=0)
    _, _, vt = np.linalg.svd(matrix, full_matrices=False)
    coords = matrix @ vt[:dims].T
    scale = np.abs(coords).max(axis=0)
    coords = coords / np.where(scale > 0, scale, 1)
    if coords.shape[1] < dims:
        coords = np.pad(coords, ((0, 0), (0, dims - coords.shape[1])))
    return {p: [round(float(x), 4) for x in row] for p, row in zip(paths, coords)}


# Notes that link widely by nature (journal, checkpoints, raw sources, the catalog) are not
# knowledge: they would glue unrelated topics into one community and pose as bridges.
# They stay in graph.json, marked "loose", but communities, PageRank and betweenness skip them.
LOOSE_PREFIXES = ("journal/", "sessions/", "raw/")
LOOSE_FILES = {"index.md"}


def is_loose(path: str) -> bool:
    return path.startswith(LOOSE_PREFIXES) or path in LOOSE_FILES


def build_graph_data(store: Store, per_note: int = 3) -> dict:
    """Everything the galaxy shows: nodes with community, degree, PageRank, betweenness,
    creation day and semantic position; links; suggested links; community summaries."""
    g = build_graph(store)
    undirected = g.to_undirected()
    core = g.subgraph([v for v in g if not is_loose(v)])
    core_undirected = core.to_undirected()
    n = core.number_of_nodes()
    communities = nx.community.louvain_communities(core_undirected, seed=42) if n else []
    communities = sorted(communities, key=len, reverse=True)
    community_of = {node: i for i, members in enumerate(communities) for node in members}
    pagerank = nx.pagerank(core) if n else {}
    # Notes that sit on many shortest paths join otherwise separate parts of the vault.
    sample = min(n, 300) if n > 1500 else None
    betweenness = nx.betweenness_centrality(core_undirected, k=sample, seed=42) if n else {}
    created = {r["path"]: r["created"] or "" for r in store.all_notes()}

    vectors = note_vectors(store)
    layout = semantic_layout(vectors)
    paths, sims = _similarities(vectors)
    suggested: dict[tuple[str, str], float] = {}
    for p in paths:
        if is_loose(p):
            continue
        for other, score in suggestions_for(p, g, paths, sims, k=per_note):
            if is_loose(other):
                continue
            key = tuple(sorted((p, other)))
            suggested[key] = max(score, suggested.get(key, 0.0))

    nodes = []
    for node, a in sorted(g.nodes(data=True)):
        item = {
            "id": node,
            "title": a.get("title", node),
            "type": a.get("type", ""),
            "community": community_of.get(node, -1),
            "degree": undirected.degree(node),
            "pagerank": round(pagerank.get(node, 0.0), 5),
            "betweenness": round(betweenness.get(node, 0.0), 5),
            "created": created.get(node, ""),
        }
        if is_loose(node):
            item["loose"] = True
        if node in layout:
            item["semantic"] = layout[node]
        nodes.append(item)

    summaries = []
    for i, members in enumerate(communities):
        top = sorted(members, key=lambda m: -pagerank.get(m, 0.0))[:5]
        summaries.append({
            "id": i,
            "label": g.nodes[top[0]].get("title", top[0]),
            "size": len(members),
            "top": top,
        })

    return {
        "version": 2,
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "nodes": nodes,
        "links": [{"source": s, "target": t} for s, t in sorted(g.edges())],
        "suggested": [
            {"source": s, "target": t, "score": v} for (s, t), v in sorted(suggested.items())
        ],
        "communities": summaries,
    }


def export_graph(store: Store, out_path: str | Path | None = None, per_note: int = 3) -> dict:
    """Writes graph.json (if `out_path`) and returns its data."""
    data = build_graph_data(store, per_note=per_note)
    if out_path:
        out = Path(out_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8"))
    return data
