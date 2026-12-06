"""Embedding backends. The model is loaded lazily, only when something needs vectors."""

from __future__ import annotations

import os
import sys
from typing import Literal, Protocol

Kind = Literal["query", "passage"]

ALIASES = {
    "bge-m3": "BAAI/bge-m3",
    "e5-small": "intfloat/multilingual-e5-small",
    "e5-base": "intfloat/multilingual-e5-base",
}
KNOWN_DIMS = {
    "BAAI/bge-m3": 1024,
    "intfloat/multilingual-e5-small": 384,
    "intfloat/multilingual-e5-base": 768,
}
# Models trained with input prefixes.
PREFIXES = {
    "intfloat/multilingual-e5-small": {"query": "query: ", "passage": "passage: "},
    "intfloat/multilingual-e5-base": {"query": "query: ", "passage": "passage: "},
}


class Embedder(Protocol):
    name: str

    @property
    def dim(self) -> int: ...

    def encode(self, texts: list[str], kind: Kind = "passage") -> list[list[float]]: ...


class SentenceTransformerEmbedder:
    """Dense vectors with sentence-transformers. CPU by default; set
    SECOND_BRAIN_DEVICE=cuda to use an NVIDIA GPU."""

    def __init__(self, model_name: str, device: str | None = None, batch_size: int = 16):
        self.name = model_name
        self.device = device or os.environ.get("SECOND_BRAIN_DEVICE") or "cpu"
        self.batch_size = batch_size
        self._model = None

    def _load(self):
        if self._model is None:
            try:
                from sentence_transformers import SentenceTransformer
            except ImportError as e:  # pragma: no cover - depends on the install
                raise RuntimeError(
                    "semantic search needs the 'embeddings' extra: uv sync --extra embeddings"
                ) from e
            print(f"brain-core: loading {self.name} on {self.device}...", file=sys.stderr)
            self._model = SentenceTransformer(self.name, device=self.device)
        return self._model

    @property
    def dim(self) -> int:
        if self.name in KNOWN_DIMS and self._model is None:
            return KNOWN_DIMS[self.name]
        model = self._load()
        getter = getattr(model, "get_embedding_dimension", None) or model.get_sentence_embedding_dimension
        return int(getter())

    def encode(self, texts: list[str], kind: Kind = "passage") -> list[list[float]]:
        prefix = PREFIXES.get(self.name, {}).get(kind, "")
        model = self._load()
        vectors = model.encode(
            [prefix + t for t in texts], batch_size=self.batch_size,
            normalize_embeddings=True, convert_to_numpy=True, show_progress_bar=False,
        )
        return vectors.astype("float32").tolist()


def make_embedder(spec: str | None) -> Embedder | None:
    """'none' or empty disables semantic search; otherwise a model name or alias."""
    if not spec or spec.lower() == "none":
        return None
    return SentenceTransformerEmbedder(ALIASES.get(spec, spec))
