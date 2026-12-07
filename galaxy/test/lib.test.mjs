import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bridges, birthDays, growth, linksVersusMeaning, orphans, prepare, searchTitles } from "../public/lib/analysis.js";
import { communityStats, linkLayout, semanticLayout } from "../public/lib/layout.js";

const sample = JSON.parse(readFileSync(new URL("../sample/graph.sample.json", import.meta.url), "utf-8"));

const tiny = {
  nodes: [
    { id: "a.md", title: "Alpha", community: 0, created: "2026-01-01", semantic: [1, 0, 0], betweenness: 0.5, pagerank: 0.3 },
    { id: "b.md", title: "Beta", community: 0, created: "2026-01-09", semantic: [-1, 0, 0], betweenness: 0, pagerank: 0.2 },
    { id: "wiki/c.md", title: "Café", community: 1, created: "", pagerank: 0.1 },
  ],
  links: [{ source: "a.md", target: "b.md" }, { source: "a.md", target: "gone.md" }],
  suggested: [{ source: "b.md", target: "wiki/c.md", score: 0.7 }],
};

test("prepare drops dangling links and builds communities when missing", () => {
  const g = prepare(tiny);
  assert.equal(g.links.length, 1);
  assert.deepEqual(g.communities.map((c) => [c.id, c.size, c.label]), [[0, 2, "Alpha"], [1, 1, "Café"]]);
  assert.ok(g.neighbors[0].has(1) && g.neighbors[1].has(0));
});

test("birth days and weekly growth count unknown dates from the start", () => {
  const g = prepare(tiny);
  const b = birthDays(g.nodes);
  assert.equal(b.days[2], null);
  assert.equal(b.last - b.first, 8);
  const { weeks } = growth(g.nodes);
  assert.deepEqual(weeks.map((w) => w.total), [2, 3]);
});

test("bridges, orphans and title search", () => {
  const g = prepare(tiny);
  assert.deepEqual(bridges(g.nodes).map((b) => b.i), [0]);
  assert.deepEqual(orphans(g.nodes, g.neighbors), [2]);
  assert.deepEqual(searchTitles(g.nodes, "cafe"), [2]);
  assert.deepEqual(searchTitles(g.nodes, "  "), []);
});

test("links versus meaning", () => {
  const g = prepare(tiny);
  const pos = semanticLayout(g.nodes, { scale: 1 });
  const r = linksVersusMeaning(g, pos);
  assert.equal(r.surprising.length, 0); // too few links to call any of them surprising
  assert.equal(r.suggested[0].score, 0.7);
});

test("layouts are deterministic and keep communities together", () => {
  const g = prepare(sample);
  const a = linkLayout(g.nodes, g.links, g.communities);
  const b = linkLayout(g.nodes, g.links, g.communities);
  assert.deepEqual(a, b);
  assert.ok(a.every(Number.isFinite));
  const stats = communityStats(g.nodes, a);
  const big = g.communities.filter((c) => c.size > 10).map((c) => stats.get(c.id));
  // Each big community is tighter than the distance to its nearest neighbour community.
  for (const s of big) {
    const nearest = Math.min(...big.filter((o) => o !== s).map((o) => Math.hypot(...s.center.map((v, k) => v - o.center[k]))));
    assert.ok(s.spread < nearest, `spread ${s.spread} vs ${nearest}`);
  }
  const m = semanticLayout(g.nodes);
  assert.ok(m.every(Number.isFinite));
});

test("the sample graph has the brain-core graph.json shape", () => {
  assert.equal(sample.version, 2);
  for (const n of sample.nodes) {
    for (const k of ["id", "title", "type", "community", "degree", "pagerank", "betweenness", "created"]) assert.ok(k in n, k);
  }
  assert.ok(sample.communities.length > 3);
});

test("loose notes sit next to what they link to, or far out", async () => {
  const { placeLoose } = await import("../public/lib/layout.js");
  const g = prepare({
    nodes: [
      { id: "wiki/a.md", title: "A", community: 0 },
      { id: "journal/2026-01-01.md", title: "J", community: -1 },
      { id: "index.md", title: "Index" },
    ],
    links: [{ source: "journal/2026-01-01.md", target: "wiki/a.md" }],
  });
  assert.deepEqual(g.nodes.map((n) => n.loose), [false, true, true]);
  const pos = placeLoose(g.nodes, g.links, new Float32Array([100, 0, 0, 0, 0, 0, 0, 0, 0]));
  assert.ok(Math.hypot(pos[3] - 100, pos[4], pos[5]) <= 46);
  assert.ok(Math.hypot(pos[6], pos[7], pos[8]) > 150);
});

import * as settings from "../public/lib/settings.js";

test("settings: defaults, reduced motion, clamping and unknown keys", () => {
  const d = settings.defaults();
  assert.equal(d.rotate, 0.25);
  assert.equal(settings.defaults(true).rotate, 0);
  assert.equal(settings.defaults(true).glow, d.glow);
  const s = settings.sanitize({ glow: 99, comets: 12.4, links: "0.3", evil: 1, starSize: Number.NaN });
  assert.equal(s.glow, 3);
  assert.equal(s.comets, 12);
  assert.equal(s.links, d.links);
  assert.equal(s.starSize, d.starSize);
  assert.ok(!("evil" in s));
});

test("settings: load and save through a storage object, bad JSON falls back", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  assert.deepEqual(settings.load(storage), settings.defaults());
  settings.save(storage, { ...settings.defaults(), glow: 1.5 });
  assert.equal(settings.load(storage).glow, 1.5);
  mem.set(settings.STORAGE_KEY, "{not json");
  assert.deepEqual(settings.load(storage), settings.defaults());
  settings.clear(storage);
  assert.equal(mem.size, 0);
});

import { inline, parseNote, stripFrontmatter } from "../public/lib/markdown.js";

test("markdown: frontmatter, blocks and safe inline tokens", () => {
  assert.equal(stripFrontmatter("---\na: 1\n---\nhi"), "hi");
  const b = parseNote("---\nt: x\n---\n# Title\n\nline one\nline two\n\n- [x] done\n  - child\n1. first\n> quote\n---\n```\n<script>\n```");
  assert.deepEqual(b.map((x) => x.t), ["h", "p", "li", "li", "li", "quote", "hr", "code"]);
  assert.equal(b[1].inline[0].v, "line one line two");
  assert.equal(b[2].checked, true);
  assert.equal(b[3].depth, 1);
  assert.equal(b[4].ordered, true);
  assert.equal(b[7].v, "<script>");
  const t = inline("see [[Note A|alias]] and [[wiki/b#sec]], [x](javascript:alert(1)), [y](https://e.com) **b** `c` *i*");
  assert.deepEqual(t.filter((x) => x.t !== "text").map((x) => [x.t, x.target ?? x.href ?? x.v]), [
    ["wiki", "Note A"], ["wiki", "wiki/b"], ["link", "https://e.com"], ["strong", "b"], ["code", "c"], ["em", "i"],
  ]);
  assert.ok(t.some((x) => x.t === "text" && x.v === "x"), "javascript: link stays plain text");
});
