// Writes sample/graph.sample.json: a made-up vault with the shape of brain-core's graph.json
// (version 2), for working on the galaxy without real notes. Deterministic.
import { writeFileSync } from "node:fs";

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = (a) => a[Math.floor(rand() * a.length)];

const topics = {
  Cooking: ["Sourdough", "Fermentation", "Knife skills", "Ramen broth", "Spice blends", "Meal prep", "Coffee brewing", "Pickles"],
  Running: ["Base training", "Intervals", "Marathon plan", "Running shoes", "Recovery", "Heart rate zones", "Trail running"],
  Programming: ["Python typing", "SQLite", "Hybrid search", "Vector embeddings", "Git workflows", "Docker", "TypeScript", "Testing", "Rust ownership"],
  Finance: ["Budget", "Index funds", "Emergency fund", "Taxes", "Retirement plan", "Expense tracking"],
  Reading: ["Dune", "Atomic Habits", "Thinking, Fast and Slow", "The Pragmatic Programmer", "Book notes method", "Reading list"],
  Garden: ["Tomatoes", "Basil", "Compost", "Watering schedule", "Seed starting", "Pests"],
  Travel: ["Japan trip", "Packing list", "Lisbon", "Train passes", "Travel budget"],
  Learning: ["Spaced repetition", "Zettelkasten", "Feynman technique", "LLM Wiki", "Second brain", "Note taking"],
};
const types = ["concept", "project", "area", "person", "source"];
const nodes = [];
const byTopic = {};
const start = Date.UTC(2025, 11, 1);
const day = (d) => new Date(start + d * 86400000).toISOString().slice(0, 10);

for (const [topic, names] of Object.entries(topics)) {
  byTopic[topic] = [];
  const add = (title, path, type) => {
    const n = { id: path, title, type, created: day(Math.floor(rand() * 360)) };
    nodes.push(n);
    byTopic[topic].push(n);
  };
  add(topic, `wiki/areas/${topic.toLowerCase()}.md`, "area");
  for (const name of names) {
    add(name, `wiki/${pick(["concepts", "projects", "sources"])}/${name.toLowerCase().replace(/\W+/g, "-")}.md`, pick(types));
    for (let i = 0; i < 2 + Math.floor(rand() * 3); i++) {
      const sub = `${name}: ${pick(["notes", "questions", "ideas", "log", "summary", "tips", "mistakes"])} ${i + 1}`;
      add(sub, `wiki/concepts/${sub.toLowerCase().replace(/\W+/g, "-")}.md`, "concept");
    }
  }
}
for (let i = 0; i < 40; i++) {
  const d = 300 + Math.floor(rand() * 65);
  nodes.push({ id: `journal/${day(d)}.md`, title: `Journal ${day(d)}`, type: "journal", created: day(d) });
}
for (let i = 0; i < 5; i++) {
  const d = 362 + i;
  nodes.push({ id: `raw/inbox/${day(d)}-capture-${i}.md`, title: `Capture ${i + 1}`, type: "capture", created: day(d) });
}
// Unique ids (sub-note names can repeat).
const seen = new Set();
for (const n of nodes) {
  while (seen.has(n.id)) n.id = n.id.replace(/\.md$/, "-x.md");
  seen.add(n.id);
}

const links = new Set();
const link = (a, b) => a !== b && links.add(`${a.id}\u0000${b.id}`);
for (const members of Object.values(byTopic)) {
  const [hub, ...rest] = members;
  for (const m of rest) {
    if (rand() < 0.6) link(hub, m);
    for (let k = 0; k < 2; k++) if (rand() < 0.5) link(m, pick(members));
  }
}
const all = Object.values(byTopic).flat();
for (let i = 0; i < 25; i++) link(pick(all), pick(all)); // a few bridges between topics
for (const n of nodes.filter((n) => n.type === "journal")) for (let k = 0; k < 2; k++) link(n, pick(all));

// Degree, a fake PageRank and betweenness, communities by topic, semantic positions by topic.
const deg = new Map(nodes.map((n) => [n.id, 0]));
for (const key of links) for (const id of key.split("\u0000")) deg.set(id, deg.get(id) + 1);
const topicNames = Object.keys(byTopic);
const topicOf = new Map();
topicNames.forEach((t, i) => byTopic[t].forEach((n) => topicOf.set(n.id, i)));
const centers = topicNames.map(() => [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]);
const out = nodes.map((n) => {
  const loose = !topicOf.has(n.id); // journal and inbox, as brain-core marks them
  const c = loose ? -1 : topicOf.get(n.id);
  const center = centers[c] ?? [0, 0, 0];
  const node = {
    id: n.id, title: n.title, type: n.type, community: c, degree: deg.get(n.id),
    pagerank: +(0.002 + deg.get(n.id) * 0.0015 * rand()).toFixed(5),
    betweenness: loose ? 0 : +(n.type === "area" ? rand() * 0.2 : rand() * 0.02).toFixed(5),
    created: n.created,
  };
  if (loose) node.loose = true;
  if (!n.id.startsWith("raw/")) {
    node.semantic = center.map((x) => +Math.max(-1, Math.min(1, x + (rand() - 0.5) * 0.35)).toFixed(4));
  }
  return node;
});
const communities = topicNames.map((label, id) => {
  const members = out.filter((n) => n.community === id).sort((a, b) => b.pagerank - a.pagerank);
  return { id, label, size: members.length, top: members.slice(0, 5).map((n) => n.id) };
}).filter((c) => c.size).sort((a, b) => b.size - a.size);

const suggested = [];
for (let i = 0; i < 30; i++) {
  const t = pick(topicNames);
  const a = pick(byTopic[t]), b = pick(byTopic[t]);
  if (a !== b && !links.has(`${a.id}\u0000${b.id}`)) suggested.push({ source: a.id, target: b.id, score: +(0.55 + rand() * 0.3).toFixed(3) });
}

const graph = {
  version: 2,
  generated: new Date(start + 366 * 86400000).toISOString().slice(0, 19) + "+00:00",
  sample: true,
  nodes: out,
  links: [...links].map((k) => k.split("\u0000")).map(([source, target]) => ({ source, target })),
  suggested,
  communities,
};
writeFileSync(new URL("../sample/graph.sample.json", import.meta.url), JSON.stringify(graph));
console.log(`sample: ${out.length} nodes, ${graph.links.length} links`);
