"""The tools as plain Python methods, shared by the MCP server and the CLI."""

from __future__ import annotations

import json
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone

from . import graph, indexer, search, vault
from .config import Settings
from .embed import Embedder, make_embedder
from .store import Store

SYNC_INTERVAL = 2.0  # seconds between filesystem scans


class Brain:
    def __init__(self, settings: Settings, embedder: Embedder | None | str = "auto"):
        self.settings = settings
        self.store = Store(settings.index_path)
        self.embedder = make_embedder(settings.embedder) if embedder == "auto" else embedder
        self._last_sync = 0.0
        self._lock = threading.Lock()

    # ------------------------------------------------------------ plumbing

    def sync(self, force: bool = False) -> dict:
        with self._lock:
            if not force and time.monotonic() - self._last_sync < SYNC_INTERVAL:
                return {}
            stats = indexer.sync(self.store, self.settings.vault, self.embedder)
            self._last_sync = time.monotonic()
            return stats.as_dict()

    @contextmanager
    def _logged(self, tool: str, **args):
        """One JSON line per tool call (the Cloudflare free plan keeps logs for 24 h only).
        Logs sizes, not the text of captures or checkpoints."""
        start = time.perf_counter()
        entry = {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), "tool": tool}
        entry.update({k: (v if not isinstance(v, str) or len(v) <= 120 else f"<{len(v)} chars>")
                      for k, v in args.items()})
        try:
            yield
            entry["ok"] = True
        except Exception as e:
            entry["ok"] = False
            entry["error"] = str(e)[:200]
            raise
        finally:
            entry["ms"] = round((time.perf_counter() - start) * 1000)
            try:
                self.settings.log_path.parent.mkdir(parents=True, exist_ok=True)
                with self.settings.log_path.open("a", encoding="utf-8") as f:
                    f.write(json.dumps(entry, ensure_ascii=False) + "\n")
            except OSError:
                pass

    # ------------------------------------------------------------ tools

    def search(self, query: str, limit: int = 5) -> list[dict]:
        with self._logged("search", query=query, limit=limit):
            self.sync()
            return search.search(self.store, query, limit, self.embedder)

    def read(self, note: str, max_chars: int = 6000) -> str:
        with self._logged("read", note=note, max_chars=max_chars):
            self.sync()
            return vault.read_note(self.store, self.settings.vault, note, max_chars)

    def neighbors(self, note: str) -> dict:
        with self._logged("neighbors", note=note):
            self.sync()
            return graph.neighbors(self.store, note)

    def facts(self, entity: str, since: str | None = None, until: str | None = None) -> list[dict]:
        with self._logged("facts", entity=entity, since=since, until=until):
            self.sync()
            return search.facts(self.store, entity, since, until)

    def capture(self, text: str, source: str | None = None) -> dict:
        with self._logged("capture", text=f"<{len(text)} chars>", source=source):
            return vault.capture(self.settings.vault, text, source, self.settings.auto_commit)

    def checkpoint(self, project: str, summary: str) -> dict:
        with self._logged("checkpoint", project=project, summary=f"<{len(summary)} chars>"):
            return vault.write_checkpoint(self.settings.vault, project, summary, self.settings.auto_commit)

    def delete(self, note: str, confirm: bool = False) -> dict:
        """Moves one note to .trash/ (see vault.trash_note) and drops it from the index."""
        with self._logged("delete", note=note, confirm=confirm):
            self.sync(force=True)
            with self._lock:
                out = vault.trash_note(self.store, self.settings.vault, note, confirm, self.settings.auto_commit)
            self.sync(force=True)
            return out

    def graph_data(self) -> dict:
        """The graph.json content, from a fresh index."""
        self.sync(force=True)
        with self._lock:
            return graph.build_graph_data(self.store)

    def export_graph(self) -> dict:
        self.sync(force=True)
        with self._lock:
            data = graph.export_graph(self.store, self.settings.graph_path)
        return {"path": str(self.settings.graph_path), "nodes": len(data["nodes"]),
                "links": len(data["links"]), "suggested": len(data["suggested"])}
