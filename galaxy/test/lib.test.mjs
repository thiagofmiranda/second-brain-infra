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
  assert.equal(r.surprising.length, 1);
  assert.equal(r.surprising[0].distance, 2);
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
