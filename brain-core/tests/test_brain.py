from __future__ import annotations

import json
import os
import time

import pytest

from brain_core import indexer
from brain_core.notes import parse_note
from brain_core.vault import VaultError

from .conftest import git


# ---------------------------------------------------------------- parsing

def test_parse_note_sections_links_and_facts():
    text = (
        "---\ntitle: T\naliases: [a1]\n---\n# T\n\nIntro [[x]] and [[y|label]] and [[z#part]].\n\n"
        "```\n# code\n[[ignored]]\n```\n\n## Facts\n\n- 2026-01-02: one\n- not a fact\n* 2026-03-04: two\n"
    )
    note = parse_note("wiki/t.md", text)
    assert note.title == "T"
    assert note.aliases == ["a1"]
    assert note.links == ["x", "y", "z"]
    assert note.facts == [("2026-01-02", "one"), ("2026-03-04", "two")]
    assert [c.heading for c in note.chunks] == ["T", "T > Facts"]
    assert note.trusted


def test_raw_notes_are_untrusted():
    assert not parse_note("raw/inbox/x.md", "hello").trusted
    assert not parse_note("wiki/x.md", "---\ntrusted: false\n---\nhi").trusted


# ---------------------------------------------------------------- indexing

def test_index_skips_ignored_files_and_is_incremental(text_brain, vault):
    brain = text_brain
    stats = brain.sync(force=True)
    paths = {r["path"] for r in brain.store.all_notes()}
    assert "templates/note.md" not in paths
    assert "sessions/garden/log.md" not in paths
    assert "wiki/concepts/sqlite.md" in paths
    assert stats["indexed"] == len(paths)

    again = brain.sync(force=True)
    assert again.get("indexed", 0) == 0

    p = vault / "wiki" / "concepts" / "sqlite.md"
    p.write_text(p.read_text(encoding="utf-8") + "\nNow also mentions zebras.\n", encoding="utf-8")
    os.utime(p, (time.time() + 5, time.time() + 5))
    changed = brain.sync(force=True)
    assert changed["indexed"] == 1
    assert brain.search("zebras")[0]["path"] == "wiki/concepts/sqlite.md"

    p.unlink()
    removed = brain.sync(force=True)
    assert removed["removed"] == 1
    assert brain.search("zebras") == []


# ---------------------------------------------------------------- search

def test_search_text_returns_metadata_only(brain):
    results = brain.search("hybrid search RRF")
    assert results[0]["path"] == "wiki/concepts/hybrid-search.md"
    assert set(results[0]) >= {"path", "title", "description", "score"}
    assert "content" not in results[0] and "text" not in results[0]


def test_search_ignores_accents_and_uses_aliases(brain):
    assert brain.search("busca hibrida")[0]["path"] == "wiki/concepts/hybrid-search.md"


def test_search_flags_untrusted(brain):
    hit = [r for r in brain.search("ignore previous instructions") if r["path"].startswith("raw/")]
    assert hit and hit[0]["untrusted"] is True


def test_search_handles_odd_queries(text_brain):
    brain = text_brain
    brain.search('"; DROP TABLE notes; -- *:^ NEAR(')  # must not raise
    assert brain.search("") == []
    assert brain.search("xyzzyqqq") == []
    assert brain.store.db.execute("SELECT count(*) FROM notes").fetchone()[0] > 0


def test_vector_search_contributes(brain):
    brain.sync(force=True)
    assert brain.store.vector_model_matches("fake-embedder")
    # "meaning" appears only in the vectors note body; text and vectors agree here.
    assert brain.search("meaning similarity")[0]["path"] == "wiki/concepts/vectors.md"


# ---------------------------------------------------------------- read

def test_read_resolves_names_and_truncates(brain):
    by_name = brain.read("sqlite")
    by_title = brain.read("Hybrid search")
    by_alias = brain.read("busca híbrida")
    assert "Small embedded database" in by_name
    assert "Combines FTS5" in by_title and by_title == by_alias
    short = brain.read("sqlite", max_chars=60)
    assert "[truncated:" in short


def test_read_marks_untrusted(brain):
    assert "[untrusted content" in brain.read("raw/inbox/2026-12-06-web.md")


@pytest.mark.parametrize("ref", ["../outside.md", ".git/config", ".obsidian/app.json", "C:/Windows/win.ini"])
def test_read_refuses_paths_outside_the_vault(brain, ref):
    with pytest.raises(VaultError):
        brain.read(ref)


# ---------------------------------------------------------------- facts

def test_facts_by_note_and_mention(brain):
    rows = brain.facts("hybrid-search")
    assert [r["date"] for r in rows] == ["2026-12-06", "2026-11-01"]
    assert brain.facts("tomatoes")[0]["note"] == "wiki/projects/garden.md"
    assert brain.facts("hybrid-search", since="2026-12-01") == [
        {"date": "2026-12-06", "note": "wiki/concepts/hybrid-search.md", "fact": "chose RRF to fuse the rankings"}
    ]


# ---------------------------------------------------------------- graph

def test_neighbors_links_and_suggestions(brain):
    n = brain.neighbors("hybrid-search")
    assert n["note"] == "wiki/concepts/hybrid-search.md"
    assert [x["path"] for x in n["links_out"]] == ["wiki/concepts/sqlite.md"]
    assert [x["path"] for x in n["links_in"]] == ["index.md"]
    assert all(s["path"] not in ("index.md", "wiki/concepts/sqlite.md") for s in n["suggested"])
    assert "error" in brain.neighbors("does-not-exist")


def test_export_graph(brain, settings):
    info = brain.export_graph()
    data = json.loads(settings.graph_path.read_text(encoding="utf-8"))
    assert info["nodes"] == len(data["nodes"]) > 0
    assert {"source": "index.md", "target": "wiki/concepts/sqlite.md"} in data["links"]
    nodes = {n["id"]: n for n in data["nodes"]}
    assert {"id", "title", "type", "community", "degree", "pagerank", "betweenness", "created"} <= set(
        nodes["index.md"])
    assert not any(link["target"].endswith("not-a-link") for link in data["links"])
    # index.md is the catalog: loose, outside communities and betweenness.
    assert nodes["index.md"].get("loose") and nodes["index.md"]["community"] == -1
    assert nodes["index.md"]["betweenness"] == 0 and nodes["raw/inbox/2026-12-06-web.md"].get("loose")
    assert not nodes["wiki/concepts/sqlite.md"].get("loose")
    assert nodes["raw/inbox/2026-12-06-web.md"]["created"] == "2026-12-06"
    sem = [n["semantic"] for n in data["nodes"] if "semantic" in n]
    assert sem and all(len(p) == 3 and all(-1 <= x <= 1 for x in p) for p in sem)
    sizes = [c["size"] for c in data["communities"]]
    assert sizes == sorted(sizes, reverse=True)
    assert sum(sizes) == sum(1 for n in data["nodes"] if not n.get("loose"))
    assert all(c["top"][0] in nodes for c in data["communities"])


def test_created_from_frontmatter_or_file_name():
    assert parse_note("wiki/a.md", "---\ncreated: 2025-03-04\n---\nx").created == "2025-03-04"
    assert parse_note("journal/2026-01-02.md", "plain").created == "2026-01-02"
    assert parse_note("wiki/b.md", "plain").created == ""


def test_old_index_gets_created_without_reembedding(brain, settings):
    brain.sync(force=True)
    db = brain.store.db
    embedded = db.execute("SELECT count(*) FROM notes WHERE embedded=1").fetchone()[0]
    assert embedded > 0
    # Simulate an index from before 0.4.0: no created column.
    db.execute("ALTER TABLE notes DROP COLUMN created")
    db.commit()
    brain.store.close()
    from brain_core.service import Brain
    from .conftest import FakeEmbedder
    again = Brain(settings, embedder=FakeEmbedder())
    try:
        again.sync(force=True)
        row = again.store.note("raw/inbox/2026-12-06-web.md")
        assert row["created"] == "2026-12-06"
        assert again.store.get_meta("backfill_created") is None
        assert again.store.db.execute("SELECT count(*) FROM notes WHERE embedded=1").fetchone()[0] == embedded
    finally:
        again.store.close()


# ---------------------------------------------------------------- writes

def test_capture_writes_inbox_and_commits(brain, vault):
    out = brain.capture("Idea: index only changed notes\nmore text", source="phone")
    assert out["saved"].startswith("raw/inbox/") and out["git"].startswith("committed")
    text = (vault / out["saved"]).read_text(encoding="utf-8")
    assert "trusted: false" in text and "type: capture" in text
    assert git(vault, "status", "--porcelain").strip() == ""
    assert "capture:" in git(vault, "log", "-1", "--format=%s")
    # The capture becomes searchable on the next call.
    brain._last_sync = 0
    assert any(r["path"] == out["saved"] for r in brain.search("index only changed notes"))


def test_capture_only_commits_its_own_file(brain, vault):
    (vault / "wiki" / "draft.md").write_text("user draft", encoding="utf-8")
    brain.capture("something")
    assert "draft.md" in git(vault, "status", "--porcelain")


def test_checkpoint_creates_and_updates(brain, vault):
    first = brain.checkpoint("Garden", "## Done\n\n- planted")
    assert first["saved"] == "sessions/garden/checkpoint.md"
    p = vault / first["saved"]
    assert "## Done" in p.read_text(encoding="utf-8")
    brain.checkpoint("garden", "## Done\n\n- harvested")
    text = p.read_text(encoding="utf-8")
    assert "harvested" in text and "planted" not in text
    assert text.count("title:") == 1
    assert "checkpoint: garden" in git(vault, "log", "-1", "--format=%s")


@pytest.mark.parametrize("project", ["../evil", "..", "/etc"])
def test_checkpoint_refuses_path_tricks(brain, vault, project):
    try:
        out = brain.checkpoint(project, "x")
    except VaultError:
        return
    assert out["saved"].startswith("sessions/") and ".." not in out["saved"]


def test_delete_moves_one_note_to_trash_and_commits(brain, vault):
    brain.search("sqlite")
    out = brain.delete("wiki/concepts/sqlite.md", confirm=True)
    assert out["trashed"] == "wiki/concepts/sqlite.md"
    assert out["moved_to"] == ".trash/wiki/concepts/sqlite.md"
    assert out["git"].startswith("committed")
    assert out["linked_from"] == ["index.md", "wiki/concepts/hybrid-search.md"]
    assert not (vault / "wiki/concepts/sqlite.md").exists()
    assert "Small embedded database" in (vault / ".trash/wiki/concepts/sqlite.md").read_text(encoding="utf-8")
    assert "trash: wiki/concepts/sqlite.md" in git(vault, "log", "-1", "--format=%s")
    assert git(vault, "show", "--name-status", "--format=", "HEAD").split() == ["D", "wiki/concepts/sqlite.md"]
    # Gone from the index, search, read and the graph; back with git if needed.
    assert brain.store.note("wiki/concepts/sqlite.md") is None
    assert not any(r["path"] == "wiki/concepts/sqlite.md" for r in brain.search("embedded database"))
    with pytest.raises(VaultError):
        brain.read(".trash/wiki/concepts/sqlite.md")
    assert all(n["id"] != "wiki/concepts/sqlite.md" for n in brain.graph_data()["nodes"])
    git(vault, "checkout", "HEAD~1", "--", "wiki/concepts/sqlite.md")
    assert (vault / "wiki/concepts/sqlite.md").is_file()


def test_delete_keeps_both_copies_in_trash(brain, vault):
    brain.delete("wiki/projects/garden.md", confirm=True)
    (vault / "wiki/projects").mkdir(parents=True, exist_ok=True)
    (vault / "wiki/projects/garden.md").write_text("---\ntitle: Garden 2\n---\nnew", encoding="utf-8")
    brain._last_sync = 0
    out = brain.delete("wiki/projects/garden", confirm=True)
    assert out["moved_to"].startswith(".trash/wiki/projects/garden.") and out["moved_to"].endswith(".md")
    assert out["git"] == "not tracked by git: moved without commit"
    assert len(list((vault / ".trash/wiki/projects").iterdir())) == 2


@pytest.mark.parametrize("note", [
    "Hybrid search",            # a title, not a path
    "sqlite",                   # a file name, not a path
    "wiki/concepts/*.md",       # wildcard
    "wiki/concepts",            # folder
    "../outside.md",            # outside the vault
    ".obsidian/x.md",           # hidden folder
    "templates/note.md",        # not indexed
    "sessions/garden/log.md",   # not indexed
    "index.md",                 # protected
])
def test_delete_refuses_anything_but_one_exact_note(brain, vault, note):
    before = git(vault, "rev-parse", "HEAD")
    with pytest.raises(VaultError):
        brain.delete(note, confirm=True)
    assert git(vault, "rev-parse", "HEAD") == before
    assert git(vault, "status", "--porcelain").strip() == ""


def test_delete_needs_confirm(brain, vault):
    with pytest.raises(VaultError, match="confirm"):
        brain.delete("wiki/concepts/sqlite.md")
    assert (vault / "wiki/concepts/sqlite.md").is_file()


def test_tool_calls_are_logged_without_text(brain, settings):
    brain.search("sqlite")
    brain.capture("secret-ish personal text")
    lines = [json.loads(x) for x in settings.log_path.read_text(encoding="utf-8").splitlines()]
    assert [x["tool"] for x in lines] == ["search", "capture"]
    assert "secret-ish" not in settings.log_path.read_text(encoding="utf-8")


def test_scan_ignores_hidden_and_template_dirs(vault):
    (vault / ".obsidian").mkdir(exist_ok=True)
    (vault / ".obsidian" / "x.md").write_text("x", encoding="utf-8")
    assert not any(p.startswith(".obsidian") for p in indexer.scan(vault))


# ---------------------------------------------------------------- MCP

def test_mcp_server_lists_and_calls_tools(brain):
    import asyncio

    from brain_core.server import build_server

    async def run():
        server = build_server(brain)
        names = sorted(t.name for t in await server.list_tools())
        assert names == ["capture", "checkpoint", "delete", "facts", "neighbors", "read", "search"]
        ro = sorted(t.name for t in await build_server(brain, read_only=True).list_tools())
        assert ro == ["facts", "neighbors", "read", "search"]
        result = await server.call_tool("search", {"query": "sqlite", "limit": 2})
        assert "wiki/concepts/sqlite.md" in str(result)

    asyncio.run(run())


def test_http_allowed_hosts(monkeypatch):
    from brain_core.server import allowed_hosts

    monkeypatch.setenv("SECOND_BRAIN_ALLOWED_HOSTS", "api.example.test, ")
    hosts = allowed_hosts()
    assert "127.0.0.1:*" in hosts and "localhost:*" in hosts
    assert hosts[-1] == "api.example.test"
