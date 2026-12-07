"""SQLite storage: notes, chunks, FTS5 full text, sqlite-vec vectors, links and facts."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from .notes import Note

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS notes(
    path TEXT PRIMARY KEY,
    title TEXT, description TEXT, type TEXT, tags TEXT, aliases TEXT,
    trusted INTEGER, mtime REAL, size INTEGER, hash TEXT,
    embedded INTEGER NOT NULL DEFAULT 0, created TEXT
);
CREATE TABLE IF NOT EXISTS chunks(
    id INTEGER PRIMARY KEY, path TEXT NOT NULL, ord INTEGER, heading TEXT, text TEXT
);
CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    title, heading, text, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS links(src TEXT NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS links_src ON links(src);
CREATE TABLE IF NOT EXISTS facts(date TEXT NOT NULL, path TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS facts_path ON facts(path);
"""


def _load_vec(db: sqlite3.Connection) -> bool:
    try:
        import sqlite_vec

        db.enable_load_extension(True)
        sqlite_vec.load(db)
        db.enable_load_extension(False)
        return True
    except Exception:
        return False


class Store:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        if str(path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path), check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self._migrate()
        self.vec_available = _load_vec(self.db)

    def _migrate(self) -> None:
        columns = {r[1] for r in self.db.execute("PRAGMA table_info(notes)")}
        if "created" not in columns:  # index built before 0.4.0
            self.db.execute("ALTER TABLE notes ADD COLUMN created TEXT")
            self.set_meta("backfill_created", "1")  # the next sync fills it without re-embedding
            self.db.commit()

    def set_created(self, path: str, created: str) -> None:
        self.db.execute("UPDATE notes SET created=? WHERE path=?", (created, path))

    def close(self) -> None:
        self.db.close()

    # ------------------------------------------------------------ meta

    def get_meta(self, key: str) -> str | None:
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row[0] if row else None

    def set_meta(self, key: str, value: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (key, value))

    # ------------------------------------------------------------ vectors

    def has_vectors(self) -> bool:
        if not self.vec_available:
            return False
        row = self.db.execute(
            "SELECT 1 FROM sqlite_master WHERE name='chunks_vec'"
        ).fetchone()
        return row is not None

    def ensure_vector_table(self, model: str, dim: int) -> None:
        """Creates the vector table; rebuilds it if the model or dimension changed."""
        if not self.vec_available:
            raise RuntimeError("sqlite-vec is not available")
        if self.has_vectors() and self.get_meta("embed_model") == model and self.get_meta("embed_dim") == str(dim):
            return
        self.db.execute("DROP TABLE IF EXISTS chunks_vec")
        self.db.execute(
            f"CREATE VIRTUAL TABLE chunks_vec USING vec0(embedding float[{int(dim)}] distance_metric=cosine)"
        )
        self.db.execute("UPDATE notes SET embedded=0")
        self.set_meta("embed_model", model)
        self.set_meta("embed_dim", str(dim))
        self.db.commit()

    def vector_model_matches(self, model: str) -> bool:
        return self.has_vectors() and self.get_meta("embed_model") == model

    # ------------------------------------------------------------ notes

    def known_files(self) -> dict[str, sqlite3.Row]:
        return {r["path"]: r for r in self.db.execute("SELECT path, mtime, size, hash, embedded FROM notes")}

    def touch(self, path: str, mtime: float, size: int) -> None:
        self.db.execute("UPDATE notes SET mtime=?, size=? WHERE path=?", (mtime, size, path))

    def delete_note(self, path: str) -> None:
        ids = [r[0] for r in self.db.execute("SELECT id FROM chunks WHERE path=?", (path,))]
        for chunk_id in ids:
            self.db.execute("DELETE FROM chunks_fts WHERE rowid=?", (chunk_id,))
            if self.has_vectors():
                self.db.execute("DELETE FROM chunks_vec WHERE rowid=?", (chunk_id,))
        self.db.execute("DELETE FROM chunks WHERE path=?", (path,))
        self.db.execute("DELETE FROM links WHERE src=?", (path,))
        self.db.execute("DELETE FROM facts WHERE path=?", (path,))
        self.db.execute("DELETE FROM notes WHERE path=?", (path,))

    def upsert_note(self, note: Note, mtime: float, size: int, digest: str) -> None:
        self.delete_note(note.path)
        self.db.execute(
            "INSERT INTO notes(path, title, description, type, tags, aliases, trusted, mtime, size, hash,"
            " embedded, created) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
            (
                note.path, note.title, note.description, note.type,
                json.dumps(note.tags, ensure_ascii=False), json.dumps(note.aliases, ensure_ascii=False),
                int(note.trusted), mtime, size, digest, note.created,
            ),
        )
        for i, chunk in enumerate(note.chunks):
            cur = self.db.execute(
                "INSERT INTO chunks(path, ord, heading, text) VALUES(?, ?, ?, ?)",
                (note.path, i, chunk.heading, chunk.text),
            )
            self.db.execute(
                "INSERT INTO chunks_fts(rowid, title, heading, text) VALUES(?, ?, ?, ?)",
                (cur.lastrowid, f"{note.title} {' '.join(note.aliases)}", chunk.heading, chunk.text),
            )
        self.db.executemany(
            "INSERT INTO links(src, target) VALUES(?, ?)", [(note.path, t) for t in note.links]
        )
        self.db.executemany(
            "INSERT INTO facts(date, path, text) VALUES(?, ?, ?)",
            [(d, note.path, t) for d, t in note.facts],
        )

    def notes_to_embed(self) -> list[str]:
        return [r[0] for r in self.db.execute("SELECT path FROM notes WHERE embedded=0 ORDER BY path")]

    def chunks_for(self, path: str) -> list[sqlite3.Row]:
        return list(self.db.execute(
            "SELECT c.id, c.heading, c.text, n.title FROM chunks c JOIN notes n ON n.path=c.path"
            " WHERE c.path=? ORDER BY c.ord", (path,),
        ))

    def save_vectors(self, path: str, items: list[tuple[int, bytes]]) -> None:
        for chunk_id, blob in items:
            self.db.execute("DELETE FROM chunks_vec WHERE rowid=?", (chunk_id,))
            self.db.execute("INSERT INTO chunks_vec(rowid, embedding) VALUES(?, ?)", (chunk_id, blob))
        self.db.execute("UPDATE notes SET embedded=1 WHERE path=?", (path,))

    def note(self, path: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM notes WHERE path=?", (path,)).fetchone()

    def all_notes(self) -> list[sqlite3.Row]:
        return list(self.db.execute("SELECT * FROM notes ORDER BY path"))

    def all_links(self) -> list[sqlite3.Row]:
        return list(self.db.execute("SELECT src, target FROM links"))

    def commit(self) -> None:
        self.db.commit()
