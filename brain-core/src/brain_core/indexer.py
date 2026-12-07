"""Incremental indexing: only notes whose file changed are parsed and embedded again."""

from __future__ import annotations

import hashlib
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from .embed import Embedder
from .notes import created_date, parse_note, split_frontmatter
from .store import Store

IGNORED_DIRS = {".obsidian", ".claude", ".git", ".trash", "templates", "node_modules", "docs", "scripts"}
IGNORED_FILES = {"README.md", "CLAUDE.md", "LICENSE.md"}
EMBED_BATCH = 32


@dataclass
class SyncStats:
    scanned: int = 0
    indexed: int = 0
    removed: int = 0
    embedded: int = 0
    seconds: float = 0.0
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if v or k in ("scanned", "seconds")}


def scan(vault: Path) -> dict[str, tuple[float, int]]:
    """Markdown files of the vault: relative path -> (mtime, size)."""
    found: dict[str, tuple[float, int]] = {}
    for p in vault.rglob("*.md"):
        rel = p.relative_to(vault)
        if any(part in IGNORED_DIRS for part in rel.parts[:-1]):
            continue
        if len(rel.parts) == 1 and rel.name in IGNORED_FILES:
            continue
        # Mechanical hook logs are noise for search.
        if rel.parts[0] == "sessions" and rel.name == "log.md":
            continue
        st = p.stat()
        found[rel.as_posix()] = (st.st_mtime, st.st_size)
    return found


def sync(store: Store, vault: Path, embedder: Embedder | None = None) -> SyncStats:
    start = time.perf_counter()
    stats = SyncStats()
    files = scan(vault)
    known = store.known_files()
    stats.scanned = len(files)

    for path in set(known) - set(files):
        store.delete_note(path)
        stats.removed += 1

    for path, (mtime, size) in files.items():
        row = known.get(path)
        if row and row["mtime"] == mtime and row["size"] == size:
            continue
        try:
            data = (vault / path).read_bytes()
        except OSError as e:
            stats.errors.append(f"{path}: {e}")
            continue
        digest = hashlib.sha1(data).hexdigest()
        if row and row["hash"] == digest:
            store.touch(path, mtime, size)
            continue
        text = data.decode("utf-8", errors="replace")
        store.upsert_note(parse_note(path, text), mtime, size, digest)
        stats.indexed += 1
    if store.get_meta("backfill_created"):
        _backfill_created(store, vault, files)
    store.commit()

    if embedder is not None and store.vec_available:
        try:
            stats.embedded = embed_pending(store, embedder)
        except Exception as e:  # text search keeps working without vectors
            stats.errors.append(f"embeddings: {e}")
            print(f"brain-core: embeddings failed: {e}", file=sys.stderr)

    stats.seconds = round(time.perf_counter() - start, 3)
    return stats


def _backfill_created(store: Store, vault: Path, files: dict) -> None:
    """Fills the `created` column of an index made before it existed."""
    for path in files:
        try:
            fm, _ = split_frontmatter((vault / path).read_text(encoding="utf-8", errors="replace"))
        except OSError:
            continue
        store.set_created(path, created_date(path, fm))
    store.db.execute("DELETE FROM meta WHERE key='backfill_created'")


def embed_pending(store: Store, embedder: Embedder) -> int:
    import sqlite_vec

    if not store.vector_model_matches(embedder.name):
        store.ensure_vector_table(embedder.name, embedder.dim)
    pending = store.notes_to_embed()
    count = 0
    for path in pending:
        chunks = store.chunks_for(path)
        items: list[tuple[int, bytes]] = []
        for i in range(0, len(chunks), EMBED_BATCH):
            batch = chunks[i : i + EMBED_BATCH]
            texts = [
                f"{c['title']}" + (f" > {c['heading']}" if c["heading"] else "") + f"\n{c['text']}"
                for c in batch
            ]
            vectors = embedder.encode(texts, kind="passage")
            items.extend((c["id"], sqlite_vec.serialize_float32(v)) for c, v in zip(batch, vectors))
        store.save_vectors(path, items)
        store.commit()
        count += 1
    return count
