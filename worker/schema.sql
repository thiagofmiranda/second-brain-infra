-- D1 schema for brain-mcp: a read-only mirror of the vault and a queue of
-- captures made while home is offline. Apply with: npm run db:init
-- The mirror holds plain note text (the vault on GitHub is encrypted; D1 is not):
-- keep the database private to the account and the Worker.

CREATE TABLE IF NOT EXISTS notes (
  path        TEXT PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  trusted     INTEGER NOT NULL DEFAULT 1,
  mtime       REAL NOT NULL,
  content     TEXT NOT NULL
);

-- Full text search over the mirror. Kept in step by the Worker (delete + insert),
-- no triggers. remove_diacritics 2: "acao" matches "ação".
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5 (
  path UNINDEXED, title, description, content,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS captures (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  text         TEXT NOT NULL,
  source       TEXT,
  created_at   TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS captures_pending ON captures (delivered_at);

-- mirror_cursor: last note copied ("<mtime>|<path>"); pruned_at: last cleanup of deleted notes
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
