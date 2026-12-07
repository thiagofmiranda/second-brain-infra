// Reads graph.json (brain-core, version 2) into indexed arrays and computes the numbers the
// analysis panel shows. Pure functions, no DOM and no Three.js.

const DAY = 86400000;
// Same rule as brain-core: journal, checkpoints, raw sources and the catalog link widely by nature.
const LOOSE = /^(raw|journal|sessions)\/|^index\.md$/;

/** Index nodes, turn links into index pairs and drop anything that points nowhere. */
export function prepare(graph) {
  const nodes = (graph.nodes ?? []).map((n) => ({
    ...n,
    community: n.community ?? -1,
    loose: n.loose ?? LOOSE.test(n.id), // older graph.json had no flag
  }));
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const pairs = (list) =>
    (list ?? [])
      .map((l) => ({ s: index.get(l.source), t: index.get(l.target), score: l.score }))
      .filter((l) => l.s !== undefined && l.t !== undefined && l.s !== l.t);
  const links = pairs(graph.links);
  const suggested = pairs(graph.suggested);

  let communities = graph.communities ?? [];
  if (!communities.length) {
    // Older graph.json without summaries: build them from the nodes.
    const sizes = new Map();
    for (const n of nodes) sizes.set(n.community, (sizes.get(n.community) ?? 0) + 1);
    communities = [...sizes].sort((a, b) => b[1] - a[1]).map(([id, size]) => {
      const top = nodes.filter((n) => n.community === id).sort((a, b) => (b.pagerank ?? 0) - (a.pagerank ?? 0));
      return { id, label: top[0]?.title ?? `Group ${id}`, size, top: top.slice(0, 5).map((n) => n.id) };
    });
  }

  const neighbors = nodes.map(() => new Set());
  for (const { s, t } of links) {
    neighbors[s].add(t);
    neighbors[t].add(s);
  }
  return { nodes, index, links, suggested, communities, neighbors, generated: graph.generated, sample: !!graph.sample };
}

const toDay = (iso) => {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) ? null : Math.floor(t / DAY);
};

/**
 * Day number (days since 1970) on which each note appeared, or null if unknown,
 * plus the first and last known days.
 */
export function birthDays(nodes) {
  const days = nodes.map((n) => (n.created ? toDay(n.created) : null));
  const known = days.filter((d) => d !== null);
  return {
    days,
    first: known.length ? Math.min(...known) : null,
    last: known.length ? Math.max(...known) : null,
  };
}

export const dayLabel = (day) => new Date(day * DAY).toISOString().slice(0, 10);

/** Notes per week and running total, for the growth chart. Unknown dates count from the start. */
export function growth(nodes) {
  const { days, first, last } = birthDays(nodes);
  if (first === null) return { weeks: [], first, last };
  const weeks = [];
  const unknown = days.filter((d) => d === null).length;
  let total = unknown;
  for (let start = first; start <= last; start += 7) {
    const added = days.filter((d) => d !== null && d >= start && d < start + 7).length;
    total += added;
    weeks.push({ start, added, total });
  }
  return { weeks, first, last };
}


/** Notes that hold separate parts together: highest betweenness first (loose notes left out). */
export function bridges(nodes, limit = 10) {
  return nodes
    .map((n, i) => ({ i, score: n.betweenness ?? 0 }))
    .filter((b) => b.score > 0 && !nodes[b.i].loose)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Notes with no links at all (journal and inbox are expected to be loose, so they are skipped). */
export function orphans(nodes, neighbors) {
  return nodes
    .map((n, i) => i)
    .filter((i) => neighbors[i].size === 0 && !nodes[i].loose);
}

/**
 * Links versus meaning. `meaningPos` is the semantic layout (xyz per node).
 * - surprising: linked notes that sit far apart in meaning (a link worth a second look);
 * - suggested: close in meaning but not linked (brain-core's suggestions, best first).
 */
export function linksVersusMeaning(prepared, meaningPos, limit = 10) {
  const { nodes, links, suggested } = prepared;
  const dist = (s, t) => {
    let d = 0;
    for (let k = 0; k < 3; k++) d += (meaningPos[s * 3 + k] - meaningPos[t * 3 + k]) ** 2;
    return Math.sqrt(d);
  };
  const hasMeaning = (i) => !!nodes[i].semantic && !nodes[i].loose;
  const measured = links
    .filter((l) => hasMeaning(l.s) && hasMeaning(l.t))
    .map((l) => ({ ...l, distance: dist(l.s, l.t) }))
    .sort((a, b) => b.distance - a.distance);
  // With few links every one of them would be "the farthest": only the top quarter of 20+ counts.
  const surprising = measured.length < 20 ? [] : measured.slice(0, Math.min(limit, Math.floor(measured.length / 4)));
  const best = suggested.filter((l) => !nodes[l.s].loose && !nodes[l.t].loose).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit);
  return { surprising, suggested: best };
}

/** Notes whose title contains every word of the query, best connected first. */
export function searchTitles(nodes, query, limit = 8) {
  const words = query.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return nodes
    .map((n, i) => ({ i, t: n.title.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "") }))
    .filter(({ t }) => words.every((w) => t.includes(w)))
    .sort((a, b) => (nodes[b.i].pagerank ?? 0) - (nodes[a.i].pagerank ?? 0))
    .slice(0, limit)
    .map(({ i }) => i);
}
