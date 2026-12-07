// Positions for the two views of the galaxy. Pure functions, no Three.js, so they run in tests.
//
// "links": each community gets a place on a sphere (largest first, golden-angle spiral) and its
//          notes settle around it with a small force simulation (springs on links, repulsion
//          inside the community, pull to the centre). Cheap enough for a few thousand notes.
// "meaning": brain-core's semantic coordinates (PCA of the note embeddings) scaled up; notes
//          without vectors sit near the semantic centre of their community.

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Small deterministic random generator, so the galaxy looks the same on every visit. */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/** Community centres on a sphere: the biggest at the poles of the spiral, radius grows with count. */
export function communityCenters(communities, radius) {
  const n = Math.max(communities.length, 1);
  const centers = new Map();
  communities.forEach((c, i) => {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * GOLDEN;
    centers.set(c.id, [Math.cos(theta) * r * radius, y * radius * 0.6, Math.sin(theta) * r * radius]);
  });
  return centers;
}

/**
 * Link layout. `nodes` have `community`; `links` use node indexes {s, t}.
 * Returns a Float32Array of xyz per node.
 */
export function linkLayout(nodes, links, communities, { iterations = 220, seed = 42 } = {}) {
  const rand = rng(seed);
  const n = nodes.length;
  const radius = 40 + 30 * Math.sqrt(n); // small vaults stay close together
  const centers = communityCenters(communities, radius);
  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  const home = new Float32Array(n * 3);
  const groups = new Map();
  nodes.forEach((node, i) => {
    const c = centers.get(node.community) ?? [0, 0, 0];
    home.set(c, i * 3);
    for (let k = 0; k < 3; k++) pos[i * 3 + k] = c[k] + (rand() - 0.5) * 60;
    if (!groups.has(node.community)) groups.set(node.community, []);
    groups.get(node.community).push(i);
  });

  const spring = 0.02, rest = 18, repel = 260, gravity = 0.012, damping = 0.82;
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    // Repulsion inside each community (O(m^2) per community, communities are small).
    for (const members of groups.values()) {
      const m = members.length > 400 ? members.filter(() => rand() < 400 / members.length) : members;
      for (let a = 0; a < m.length; a++) {
        const i = m[a] * 3;
        for (let b = a + 1; b < m.length; b++) {
          const j = m[b] * 3;
          const dx = pos[i] - pos[j], dy = pos[i + 1] - pos[j + 1], dz = pos[i + 2] - pos[j + 2];
          const d2 = dx * dx + dy * dy + dz * dz + 0.01;
          if (d2 > 6400) continue;
          const f = (repel / d2) * cool;
          vel[i] += dx * f; vel[i + 1] += dy * f; vel[i + 2] += dz * f;
          vel[j] -= dx * f; vel[j + 1] -= dy * f; vel[j + 2] -= dz * f;
        }
      }
    }
    // Springs: links inside a community pull hard, bridges between communities barely.
    for (const { s, t } of links) {
      const i = s * 3, j = t * 3;
      const same = nodes[s].community === nodes[t].community;
      const dx = pos[j] - pos[i], dy = pos[j + 1] - pos[i + 1], dz = pos[j + 2] - pos[i + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01;
      const f = ((same ? spring : spring * 0.04) * (d - rest)) / d;
      vel[i] += dx * f; vel[i + 1] += dy * f; vel[i + 2] += dz * f;
      vel[j] -= dx * f; vel[j + 1] -= dy * f; vel[j + 2] -= dz * f;
    }
    for (let i = 0; i < n * 3; i++) {
      vel[i] = (vel[i] + (home[i] - pos[i]) * gravity) * damping;
      pos[i] += vel[i];
    }
  }
  return pos;
}

/** Meaning layout from `node.semantic` ([-1, 1]^3). */
export function semanticLayout(nodes, { scale = null, seed = 7 } = {}) {
  const rand = rng(seed);
  const n = nodes.length;
  const s = scale ?? 60 + 30 * Math.sqrt(n);
  const sums = new Map();
  for (const node of nodes) {
    if (!node.semantic) continue;
    const acc = sums.get(node.community) ?? [0, 0, 0, 0];
    for (let k = 0; k < 3; k++) acc[k] += node.semantic[k];
    acc[3]++;
    sums.set(node.community, acc);
  }
  const pos = new Float32Array(n * 3);
  nodes.forEach((node, i) => {
    let p = node.semantic;
    if (!p) {
      const acc = sums.get(node.community);
      p = acc ? [acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3]] : [0, 0, 0];
      p = p.map((x) => x + (rand() - 0.5) * 0.15);
    }
    for (let k = 0; k < 3; k++) pos[i * 3 + k] = p[k] * s;
  });
  return pos;
}

/** Mean position and spread (RMS distance) of each community in a layout. */
export function communityStats(nodes, pos) {
  const acc = new Map();
  nodes.forEach((node, i) => {
    const a = acc.get(node.community) ?? { sum: [0, 0, 0], count: 0, members: [] };
    for (let k = 0; k < 3; k++) a.sum[k] += pos[i * 3 + k];
    a.count++;
    a.members.push(i);
    acc.set(node.community, a);
  });
  const out = new Map();
  for (const [id, a] of acc) {
    const c = a.sum.map((x) => x / a.count);
    let sq = 0;
    for (const i of a.members) {
      for (let k = 0; k < 3; k++) sq += (pos[i * 3 + k] - c[k]) ** 2;
    }
    out.set(id, { center: c, spread: Math.sqrt(sq / a.count) || 10, count: a.count });
  }
  return out;
}

/**
 * Loose notes (journal, checkpoints, sources) have no community of their own: put each one
 * just outside the notes it links to, or in a ring far out if it links to nothing.
 * Returns the same array, changed in place.
 */
export function placeLoose(nodes, links, pos, { seed = 13 } = {}) {
  const rand = rng(seed);
  const near = nodes.map(() => []);
  for (const { s, t } of links) {
    if (nodes[s].loose && !nodes[t].loose) near[s].push(t);
    if (nodes[t].loose && !nodes[s].loose) near[t].push(s);
  }
  let far = 0;
  for (let i = 0; i < nodes.length; i++) if (!nodes[i].loose) far = Math.max(far, Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
  far = far * 1.25 + 60;
  nodes.forEach((node, i) => {
    if (!node.loose) return;
    if (near[i].length) {
      const c = [0, 0, 0];
      for (const j of near[i]) for (let k = 0; k < 3; k++) c[k] += pos[j * 3 + k] / near[i].length;
      const r = 25 + rand() * 20, th = rand() * Math.PI * 2, u = rand() * 2 - 1, s = Math.sqrt(1 - u * u);
      pos.set([c[0] + Math.cos(th) * s * r, c[1] + u * r, c[2] + Math.sin(th) * s * r], i * 3);
    } else {
      const th = rand() * Math.PI * 2;
      pos.set([Math.cos(th) * far, (rand() - 0.5) * 40, Math.sin(th) * far], i * 3);
    }
  });
  return pos;
}
