"""Markdown note parsing: frontmatter, wikilinks, section chunks and dated facts."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath

MAX_CHUNK_CHARS = 3000
FACT_HEADINGS = {"facts", "fatos"}

LINK = re.compile(r"!?\[\[([^\]\|#\^]+)")
CODE = re.compile(r"```.*?```|`[^`\n]*`", re.S)
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
FACT = re.compile(r"^\s*[-*]\s+(\d{4}-\d{2}-\d{2})\s*:\s*(.+?)\s*$")
DATE = re.compile(r"(\d{4}-\d{2}-\d{2})")


@dataclass
class Chunk:
    heading: str
    text: str


@dataclass
class Note:
    path: str  # relative to the vault, posix separators
    title: str
    description: str
    type: str
    tags: list[str]
    aliases: list[str]
    trusted: bool
    links: list[str] = field(default_factory=list)
    chunks: list[Chunk] = field(default_factory=list)
    facts: list[tuple[str, str]] = field(default_factory=list)
    created: str = ""  # YYYY-MM-DD or empty

    @property
    def stem(self) -> str:
        return PurePosixPath(self.path).stem


def split_frontmatter(text: str) -> tuple[dict, str]:
    """Minimal YAML frontmatter reader (key: value, [a, b] lists and '- item' lists)."""
    text = text.lstrip("﻿")
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    data: dict = {}
    key = None
    for line in text[3:end].splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = re.match(r"^([\w-]+):\s*(.*)$", line)
        if m:
            key, value = m.group(1), m.group(2).split(" #")[0].strip()
            if value.startswith("[") and value.endswith("]"):
                data[key] = [v.strip().strip("\"'") for v in value[1:-1].split(",") if v.strip()]
            else:
                data[key] = value.strip("\"'")
        elif key and line.strip().startswith("- "):
            current = data.get(key)
            items = current if isinstance(current, list) else []
            items.append(line.strip()[2:].strip().strip("\"'"))
            data[key] = items
    body = text[end + 4 :]
    body = body.split("\n", 1)[1] if "\n" in body else ""
    return data, body


def _as_list(value) -> list[str]:
    if isinstance(value, list):
        return [v for v in value if v]
    return [value] if value else []


def created_date(rel_path: str, fm: dict) -> str:
    """Creation day: frontmatter `created`, else a date in the file name, else empty.

    File times are useless here: a git clone stamps every file with the clone time.
    """
    for value in (fm.get("created"), PurePosixPath(rel_path).stem):
        m = DATE.search(value) if isinstance(value, str) else None
        if m:
            return m.group(1)
    return ""


def extract_links(body: str) -> list[str]:
    seen: dict[str, None] = {}
    for m in LINK.finditer(CODE.sub("", body)):
        target = m.group(1).strip()
        if target.lower().endswith(".md"):
            target = target[:-3]
        if target:
            seen.setdefault(target, None)
    return list(seen)


def _sections(body: str) -> list[tuple[list[str], list[str]]]:
    """Splits the body by headings, ignoring '#' lines inside code fences.

    Returns (heading path, lines) per section.
    """
    sections: list[tuple[list[str], list[str]]] = []
    path: list[tuple[int, str]] = []
    lines: list[str] = []
    in_code = False
    for line in body.splitlines():
        if FENCE.match(line):
            in_code = not in_code
        m = None if in_code else HEADING.match(line)
        if m:
            sections.append(([h for _, h in path], lines))
            level, title = len(m.group(1)), m.group(2).strip()
            path = [(lv, h) for lv, h in path if lv < level] + [(level, title)]
            lines = []
        else:
            lines.append(line)
    sections.append(([h for _, h in path], lines))
    return sections


def _split_long(text: str) -> list[str]:
    if len(text) <= MAX_CHUNK_CHARS:
        return [text]
    parts, current = [], ""
    for para in re.split(r"\n\s*\n", text):
        if current and len(current) + len(para) + 2 > MAX_CHUNK_CHARS:
            parts.append(current)
            current = para
        else:
            current = f"{current}\n\n{para}" if current else para
        while len(current) > MAX_CHUNK_CHARS:
            parts.append(current[:MAX_CHUNK_CHARS])
            current = current[MAX_CHUNK_CHARS:]
    if current:
        parts.append(current)
    return parts


def parse_note(rel_path: str, text: str) -> Note:
    fm, body = split_frontmatter(text)
    stem = PurePosixPath(rel_path).stem
    sections = _sections(body)

    title = fm.get("title") if isinstance(fm.get("title"), str) else ""
    if not title:
        for heading_path, _ in sections:
            if heading_path:
                title = heading_path[0]
                break
    title = title or stem

    trusted = str(fm.get("trusted", "true")).lower() != "false" and not rel_path.startswith("raw/")

    note = Note(
        path=rel_path,
        title=title,
        description=fm.get("description", "") if isinstance(fm.get("description"), str) else "",
        type=fm.get("type", "") if isinstance(fm.get("type"), str) else "",
        tags=_as_list(fm.get("tags")),
        aliases=_as_list(fm.get("aliases")),
        trusted=trusted,
        links=extract_links(body),
        created=created_date(rel_path, fm),
    )

    for heading_path, lines in sections:
        content = "\n".join(lines).strip()
        heading = " > ".join(heading_path)
        if heading_path and heading_path[-1].strip().lower() in FACT_HEADINGS:
            for line in lines:
                m = FACT.match(line)
                if m:
                    note.facts.append((m.group(1), m.group(2)))
        if not content:
            continue
        for part in _split_long(content):
            note.chunks.append(Chunk(heading=heading, text=part))

    if not note.chunks and (note.title or note.description):
        # Empty notes still need to be findable by title and description.
        note.chunks.append(Chunk(heading="", text=note.description or note.title))
    return note
