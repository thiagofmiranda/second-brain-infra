"""Settings: which vault to serve and where the index lives.

The vault list comes from the same file the vault template's hooks use
(~/.claude/second-brain.json). The index holds note text in plain form, so it
lives OUTSIDE the vault (default ~/.cache/second-brain/), never next to files
that git-crypt protects.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path


def expand(p: str | Path) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(str(p)))).resolve()


def config_path() -> Path:
    return expand(os.environ.get("SECOND_BRAIN_CONFIG", "~/.claude/second-brain.json"))


def index_dir() -> Path:
    return expand(os.environ.get("SECOND_BRAIN_INDEX_DIR", "~/.cache/second-brain"))


@dataclass(frozen=True)
class Settings:
    vault_name: str
    vault: Path
    index_path: Path
    log_path: Path
    graph_path: Path
    auto_commit: bool
    embedder: str  # "bge-m3", "none" or a sentence-transformers model name


def load_settings(vault_name: str | None = None, vault_path: str | Path | None = None) -> Settings:
    cfg: dict = {}
    path = config_path()
    if path.exists():
        cfg = json.loads(path.read_text(encoding="utf-8"))

    if vault_path:
        vault = expand(vault_path)
        name = vault_name or vault.name
    else:
        name = vault_name or os.environ.get("SECOND_BRAIN_VAULT") or cfg.get("default", "personal")
        vaults = cfg.get("vaults", {})
        if name not in vaults:
            raise ValueError(f"vault '{name}' not found in {path}; known: {sorted(vaults) or 'none'}")
        vault = expand(vaults[name])

    if not vault.is_dir():
        raise ValueError(f"vault folder does not exist: {vault}")

    base = index_dir()
    return Settings(
        vault_name=name,
        vault=vault,
        index_path=base / f"{name}.db",
        log_path=base / "logs" / f"{name}-tools.jsonl",
        graph_path=base / f"{name}-graph.json",
        auto_commit=bool(cfg.get("auto_commit", True)),
        embedder=os.environ.get("SECOND_BRAIN_EMBEDDER", cfg.get("embedder", "bge-m3")),
    )
