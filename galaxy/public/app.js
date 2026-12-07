// The galaxy: notes as stars, communities as nebulae, links as faint threads with comets on them.
// Reads graph.json (brain-core, version 2): titles, paths and the numbers brain-core computed
// at home. A note's text is fetched only when that note is opened (/note, from the D1 mirror).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { bridges, birthDays, dayLabel, growth, linksVersusMeaning, orphans, prepare, searchTitles } from "./lib/analysis.js";
import { communityStats, linkLayout, placeLoose, rng, semanticLayout } from "./lib/layout.js";
import * as settings from "./lib/settings.js";
import { parseNote } from "./lib/markdown.js";

const $ = (id) => document.getElementById(id);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const NEVER = -1e9; // birth day of notes without a creation date: always there
const SMALL_VAULT = 40;
const coreCount = () => G.nodes.filter((n) => !n.loose).length; // up to this many notes, every star gets its title and every group a nebula
const S = settings.load(globalThis.localStorage, reducedMotion); // interface settings (gear panel), saved in this browser

// ------------------------------------------------------------------ data

async function loadGraph() {
  const res = await fetch("graph.json", { cache: "no-store", credentials: "same-origin", redirect: "error" });
  if (!res.ok) throw new Error(res.status === 404 ? "No graph yet: it is copied from home once an hour." : `graph.json: ${res.status}`);
  return res.json();
}

let G; // prepared graph
let born; // birth day per node (NEVER if unknown)
let posLinks, posMeaning, statsLinks, statsMeaning;
let colors; // THREE.Color per community id

function communityColor(id) {
  if (!colors.has(id)) {
    const c = new THREE.Color();
    if (id < 0) c.setHSL(0.62, 0.1, 0.7);
    else c.setHSL((0.58 + id * 0.618034) % 1, 0.7, 0.62);
    colors.set(id, c);
  }
  return colors.get(id);
}

// ------------------------------------------------------------------ scene

const canvas = $("scene");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x02030a);
const camera = new THREE.PerspectiveCamera(55, 1, 1, 40000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.autoRotate = S.rotate > 0;
controls.autoRotateSpeed = S.rotate;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), S.glow, S.glowRadius, S.glowThreshold);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  drawGrowth();
}
addEventListener("resize", resize);

/** Soft round sprite drawn on a canvas (no image files, nothing fetched). */
function glowTexture(size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.45)");
  grad.addColorStop(0.6, "rgba(255,255,255,0.08)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const glow = glowTexture();

let backgroundMaterial;
function backgroundStars() {
  const rand = rng(99);
  const n = 5000;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2, r = 9000 + rand() * 9000;
    const s = Math.sqrt(1 - u * u);
    pos.set([Math.cos(th) * s * r, u * r, Math.sin(th) * s * r], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  backgroundMaterial = new THREE.PointsMaterial({ size: 1.4, sizeAttenuation: false, color: 0x8890b0, transparent: true, opacity: S.background });
  scene.add(new THREE.Points(geo, backgroundMaterial));
}

// ------------------------------------------------------------------ stars

const uniforms = {
  uTime: { value: 0 },
  uDay: { value: 0 },
  uPixel: { value: renderer.getPixelRatio() },
  uShowLoose: { value: 0 }, // journal, checkpoints, raw sources, index: hidden until asked for
  uStarSize: { value: S.starSize },
  uTwinkle: { value: S.twinkle },
  uBrightness: { value: S.brightness },
};
let showLoose = false;
const isLoose = (i) => looseNow[i] === 1;
let looseNow; // 1 = loose and currently hidden by default rules (arrivals excepted)

const starMaterial = new THREE.ShaderMaterial({
  uniforms,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    attribute float size; attribute float phase; attribute float born; attribute float appear; attribute float focus;
    attribute float loose; attribute vec3 color;
    uniform float uTime; uniform float uDay; uniform float uPixel; uniform float uShowLoose;
    uniform float uStarSize; uniform float uTwinkle; uniform float uBrightness;
    varying vec3 vColor; varying float vAlpha;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      float age = uDay - born;
      float shown = born < -1e8 ? 1.0 : smoothstep(-0.5, 2.0, age);
      float since = uTime - appear;
      shown *= step(0.0, since);
      float flash = born < -1e8 ? 0.0 : step(0.0, age) * (1.0 - smoothstep(0.0, 12.0, age));
      flash = max(flash, appear > 0.0 ? step(0.0, since) * (1.0 - smoothstep(0.0, 2.5, since)) * 2.0 : 0.0);
      float amp = min(0.18 * uTwinkle, 0.45);
      float twinkle = 1.0 - amp + amp * sin(uTime * 1.7 + phase) * sin(uTime * 0.63 + phase * 2.1);
      gl_PointSize = size * uStarSize * twinkle * (1.0 + flash) * uPixel * (320.0 / -mv.z);
      vColor = color * uBrightness * (1.0 + flash * 0.8);
      vAlpha = shown * focus * mix(1.0, uShowLoose, loose);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vColor; varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      float core = smoothstep(0.5, 0.0, d);
      float hot = pow(core, 6.0);
      gl_FragColor = vec4(vColor * (core * 0.55 + hot * 1.6) + hot * 0.6, vAlpha * core);
    }`,
});

let stars, starGeo;
function buildStars() {
  const n = G.nodes.length;
  starGeo = new THREE.BufferGeometry();
  const maxPr = Math.max(...G.nodes.map((x) => x.pagerank ?? 0), 1e-9);
  const rand = rng(5);
  const size = new Float32Array(n), phase = new Float32Array(n), col = new Float32Array(n * 3);
  const bornAttr = new Float32Array(n), appear = new Float32Array(n), focus = new Float32Array(n).fill(1);
  const white = new THREE.Color(1, 1, 1);
  G.nodes.forEach((node, i) => {
    size[i] = node.loose ? 6 : (coreCount() <= SMALL_VAULT ? 11 : 6) + Math.sqrt((node.pagerank ?? 0) / maxPr) * 18;
    phase[i] = rand() * 100;
    const c = communityColor(node.community).clone().lerp(white, 0.35);
    col.set([c.r, c.g, c.b], i * 3);
    bornAttr[i] = born[i];
  });
  starGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(posLinks), 3));
  starGeo.setAttribute("size", new THREE.BufferAttribute(size, 1));
  starGeo.setAttribute("phase", new THREE.BufferAttribute(phase, 1));
  starGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  starGeo.setAttribute("born", new THREE.BufferAttribute(bornAttr, 1));
  starGeo.setAttribute("appear", new THREE.BufferAttribute(appear, 1));
  starGeo.setAttribute("focus", new THREE.BufferAttribute(focus, 1));
  starGeo.setAttribute("loose", new THREE.BufferAttribute(Float32Array.from(looseNow), 1));
  stars = new THREE.Points(starGeo, starMaterial);
  stars.frustumCulled = false;
  scene.add(stars);
}

// ------------------------------------------------------------------ links

const lineMaterial = (opacity) =>
  new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uOpacity: { value: opacity } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float born; attribute float focus; attribute float loose; attribute vec3 color;
      uniform float uDay; uniform float uShowLoose;
      varying float vAlpha; varying vec3 vColor;
      void main() {
        vAlpha = (born < -1e8 ? 1.0 : smoothstep(-0.5, 2.0, uDay - born)) * focus * mix(1.0, uShowLoose, loose);
        vColor = color;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity; varying float vAlpha; varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, uOpacity * vAlpha); }`,
  });

let linkLines, suggestLines;
function buildLines(list, opacity, tint) {
  const m = list.length;
  const geo = new THREE.BufferGeometry();
  const col = new Float32Array(m * 6), b = new Float32Array(m * 2), focus = new Float32Array(m * 2).fill(1);
  const loose = new Float32Array(m * 2);
  list.forEach(({ s, t }, k) => {
    const cs = tint ?? communityColor(G.nodes[s].community), ct = tint ?? communityColor(G.nodes[t].community);
    col.set([cs.r, cs.g, cs.b, ct.r, ct.g, ct.b], k * 6);
    const when = Math.max(born[s], born[t]);
    b[k * 2] = b[k * 2 + 1] = when;
    loose[k * 2] = loose[k * 2 + 1] = isLoose(s) || isLoose(t) ? 1 : 0;
  });
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(m * 6), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("born", new THREE.BufferAttribute(b, 1));
  geo.setAttribute("focus", new THREE.BufferAttribute(focus, 1));
  geo.setAttribute("loose", new THREE.BufferAttribute(loose, 1));
  const lines = new THREE.LineSegments(geo, lineMaterial(opacity));
  lines.frustumCulled = false;
  lines.userData.list = list;
  scene.add(lines);
  return lines;
}

function updateLines(lines, pos) {
  const arr = lines.geometry.attributes.position.array;
  lines.userData.list.forEach(({ s, t }, k) => {
    arr.set(pos.subarray(s * 3, s * 3 + 3), k * 6);
    arr.set(pos.subarray(t * 3, t * 3 + 3), k * 6 + 3);
  });
  lines.geometry.attributes.position.needsUpdate = true;
}

// ------------------------------------------------------------------ nebulae

const NEBULA_OPACITY = 0.028;
const nebulae = new Map(); // community id -> { points, material, members }
function buildNebulae() {
  const rand = rng(11);
  const gauss = () => {
    const u = rand() || 1e-9, v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  for (const c of G.communities) {
    if (c.size < 2 && coreCount() > SMALL_VAULT) continue;
    const count = Math.min(260, Math.max(40, c.size * 6));
    const pos = new Float32Array(count * 3), col = new Float32Array(count * 3);
    const base = communityColor(c.id);
    const tint = new THREE.Color();
    // A flattened, slightly twisted cloud reads as a nebula rather than a ball.
    const tilt = rand() * Math.PI;
    for (let i = 0; i < count; i++) {
      const x = gauss() * 0.9, y = gauss() * 0.35, z = gauss() * 0.9;
      const a = tilt + Math.hypot(x, z) * 0.8;
      pos.set([x * Math.cos(a) - z * Math.sin(a), y, x * Math.sin(a) + z * Math.cos(a)], i * 3);
      tint.copy(base).offsetHSL((rand() - 0.5) * 0.08, 0, (rand() - 0.5) * 0.2);
      col.set([tint.r, tint.g, tint.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const material = new THREE.PointsMaterial({
      size: 1, map: glow, vertexColors: true, transparent: true, opacity: NEBULA_OPACITY,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const points = new THREE.Points(geo, material);
    points.frustumCulled = false;
    scene.add(points);
    const members = G.nodes.map((n, i) => (n.community === c.id ? i : -1)).filter((i) => i >= 0);
    nebulae.set(c.id, { points, material, members, spin: (rand() - 0.5) * 0.02 });
  }
}

function placeNebulae(mix) {
  for (const [id, neb] of nebulae) {
    const a = statsLinks.get(id), b = statsMeaning.get(id);
    if (!a || !b) continue;
    const center = a.center.map((v, k) => v + (b.center[k] - v) * mix);
    const spread = a.spread + (b.spread - a.spread) * mix;
    neb.points.position.set(...center);
    const s = Math.max(spread * 1.25, 14);
    neb.points.scale.setScalar(s);
    neb.material.size = s * 1.8;
  }
}

function nebulaVisibility(day) {
  for (const neb of nebulae.values()) {
    const shown = neb.members.filter((i) => born[i] <= day).length / neb.members.length;
    neb.material.opacity = NEBULA_OPACITY * S.nebula * shown * (selected === null ? 1 : 0.5);
  }
}

// ------------------------------------------------------------------ comets

const MAX_COMETS = 80, TAIL = 7;
let cometGeo, comets = [];
const cometMaterial = new THREE.ShaderMaterial({
  uniforms,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */ `
    attribute float alpha; uniform float uPixel; varying float vAlpha;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = (2.0 + alpha * 5.0) * uPixel * (320.0 / -mv.z);
      vAlpha = alpha;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      gl_FragColor = vec4(vec3(0.75, 0.9, 1.0) * 1.6, vAlpha * smoothstep(0.5, 0.0, d));
    }`,
});

function buildComets() {
  const total = (MAX_COMETS + 12) * TAIL; // spare slots for inbox arrivals
  cometGeo = new THREE.BufferGeometry();
  cometGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(total * 3), 3));
  cometGeo.setAttribute("alpha", new THREE.BufferAttribute(new Float32Array(total), 1));
  const pts = new THREE.Points(cometGeo, cometMaterial);
  pts.frustumCulled = false;
  scene.add(pts);
  const rand = rng(3);
  for (let i = 0; i < MAX_COMETS; i++) comets.push({ link: null, t: rand(), speed: 0, rand });
}

const cometRand = rng(17);
function stepComets(dt, pos, day) {
  const p = cometGeo.attributes.position.array, a = cometGeo.attributes.alpha.array;
  a.fill(0);
  const visible = (l) => born[l.s] <= day && born[l.t] <= day && (showLoose || (!isLoose(l.s) && !isLoose(l.t)));
  let slot = 0;
  const draw = (from, to, t, fade = 1) => {
    for (let k = 0; k < TAIL; k++) {
      const tt = t - k * 0.025;
      if (tt < 0) break;
      const v = slot * TAIL + k;
      for (let d = 0; d < 3; d++) p[v * 3 + d] = from[d] + (to[d] - from[d]) * tt;
      a[v] = (1 - k / TAIL) * fade * Math.min(1, (1 - t) * 6);
    }
    slot++;
  };
  if (G.links.length) {
    for (const c of comets.slice(0, S.comets)) {
      if (!c.link || c.t >= 1) {
        const l = G.links[Math.floor(cometRand() * G.links.length)];
        c.link = visible(l) ? l : null;
        c.t = 0;
        c.speed = 0.25 + cometRand() * 0.35;
        if (cometRand() < 0.5 && c.link) c.link = { s: c.link.t, t: c.link.s };
      }
      if (!c.link) { slot++; continue; }
      c.t += dt * c.speed * S.cometSpeed;
      draw(pos.subarray(c.link.s * 3, c.link.s * 3 + 3), pos.subarray(c.link.t * 3, c.link.t * 3 + 3), Math.min(c.t, 1), 0.8);
    }
  }
  for (const arr of arrivals) {
    const t = (uniforms.uTime.value - arr.start) / arr.duration;
    if (t < 0 || t > 1) { slot++; continue; }
    const to = pos.subarray(arr.i * 3, arr.i * 3 + 3);
    const eased = 1 - (1 - t) ** 3;
    draw(arr.from, to, eased, 1.2);
  }
  cometGeo.attributes.position.needsUpdate = true;
  cometGeo.attributes.alpha.needsUpdate = true;
}

// New captures in the inbox fly in as comets and light up as stars.
const arrivals = [];
function scheduleArrivals() {
  const generated = Date.parse(G.generated ?? "") || Date.now();
  const recent = G.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.id.startsWith("raw/inbox/") && n.created && generated - Date.parse(`${n.created}T00:00:00Z`) < 8 * 86400000)
    .slice(0, 12);
  const appear = starGeo.attributes.appear.array;
  const rand = rng(23);
  recent.forEach(({ i }, k) => {
    const start = 2.5 + k * 1.3, duration = 3.2;
    const dir = new THREE.Vector3(rand() - 0.5, rand() * 0.6 - 0.3, rand() - 0.5).normalize().multiplyScalar(4000);
    arrivals.push({ i, start, duration, from: [dir.x, dir.y, dir.z] });
    appear[i] = start + duration;
    looseNow[i] = 0; // a new capture stays visible: showing what just arrived is its job
  });
  starGeo.attributes.loose.array.set(looseNow);
  starGeo.attributes.loose.needsUpdate = true;
  starGeo.attributes.appear.needsUpdate = true;
}

// ------------------------------------------------------------------ layout switching

let view = "links", mix = 0, mixFrom = 0, mixTo = 0, mixStart = 0;
const current = () => starGeo.attributes.position.array;

function applyMix(m) {
  const p = current();
  for (let i = 0; i < p.length; i++) p[i] = posLinks[i] + (posMeaning[i] - posLinks[i]) * m;
  starGeo.attributes.position.needsUpdate = true;
  updateLines(linkLines, p);
  updateLines(suggestLines, p);
  placeNebulae(m);
}

function setView(next) {
  view = next;
  mixFrom = mix;
  mixTo = next === "meaning" ? 1 : 0;
  mixStart = performance.now();
  $("view").textContent = next === "meaning" ? "View: meaning" : "View: links";
  overview(next === "meaning" ? statsMeaning : statsLinks);
}

/** Flies back to where the whole layout fits on screen. */
function overview(stats, duration = 1800) {
  const all = [...stats.values()];
  const center = [0, 1, 2].map((k) => all.reduce((s, x) => s + x.center[k] * x.count, 0) / all.reduce((s, x) => s + x.count, 0));
  const radius = Math.max(...all.map((s) => Math.hypot(...s.center.map((v, k) => v - center[k])) + s.spread), 80);
  flyTo(center, radius * 2.1, duration);
}

// ------------------------------------------------------------------ camera moves

let flight = null;
function flyTo(target, distance, duration = S.flight * 1000) {
  const dir = camera.position.clone().sub(controls.target).normalize();
  flight = {
    fromPos: camera.position.clone(), fromTarget: controls.target.clone(),
    toTarget: new THREE.Vector3(...target), toPos: new THREE.Vector3(...target).add(dir.multiplyScalar(distance)),
    start: performance.now(), duration,
  };
}

function stepFlight(now) {
  if (!flight) return;
  const t = Math.min(1, (now - flight.start) / flight.duration);
  const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  camera.position.lerpVectors(flight.fromPos, flight.toPos, e);
  controls.target.lerpVectors(flight.fromTarget, flight.toTarget, e);
  if (t >= 1) flight = null;
}

// ------------------------------------------------------------------ selection and panels

let selected = null;
function select(i, fly = true) {
  selected = i;
  const focusStars = starGeo.attributes.focus.array;
  const near = i === null ? null : G.neighbors[i];
  for (let k = 0; k < focusStars.length; k++) focusStars[k] = i === null || k === i || near.has(k) ? 1 : 0.18;
  starGeo.attributes.focus.needsUpdate = true;
  for (const lines of [linkLines, suggestLines]) {
    const f = lines.geometry.attributes.focus.array;
    lines.userData.list.forEach(({ s, t }, k) => {
      f[k * 2] = f[k * 2 + 1] = i === null ? 1 : s === i || t === i ? 3.5 : 0.25;
    });
    lines.geometry.attributes.focus.needsUpdate = true;
  }
  nebulaVisibility(uniforms.uDay.value);
  if (i === null) {
    contentRequest++;
    $("note").hidden = true;
    return;
  }
  const n = G.nodes[i];
  $("note").hidden = false;
  $("note-type").textContent = n.type || "note";
  $("note-title").textContent = n.title;
  $("note-path").textContent = n.id;
  const rank = [...G.nodes].sort((a, b) => (b.pagerank ?? 0) - (a.pagerank ?? 0)).indexOf(n) + 1;
  const community = G.communities.find((c) => c.id === n.community);
  const stats = [
    ["Created", n.created || "unknown"],
    ["Links", String(G.neighbors[i].size)],
    ["Importance", `#${rank} of ${G.nodes.length}`],
    ["Bridge score", (n.betweenness ?? 0).toFixed(3)],
    ["Nebula", community ? community.label : "none"],
  ];
  $("note-stats").replaceChildren(...stats.flatMap(([k, v]) => [el("dt", k), el("dd", v)]));
  $("note-links").replaceChildren(
    ...[...G.neighbors[i]].sort((a, b) => G.nodes[a].title.localeCompare(G.nodes[b].title)).map((j) => item(G.nodes[j].title, () => select(j))),
  );
  showContent(i);
  if (fly) {
    const p = current();
    flyTo([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]], 120);
  }
}

// ------------------------------------------------------------------ note text

let contentRequest = 0;
async function showContent(i) {
  const id = ++contentRequest;
  const box = $("note-body");
  box.replaceChildren(el("p", "Loading…", "muted"));
  $("note-warning").hidden = true;
  let data;
  try {
    const res = await fetch(`note?path=${encodeURIComponent(G.nodes[i].id)}`, { cache: "no-store", credentials: "same-origin", redirect: "error" });
    data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 404 ? "This note is not in the cloud copy yet (it is refreshed from home every few minutes)." : res.status === 501 ? "Note text is not available here." : `Could not load the text (${res.status}).`);
  } catch (e) {
    if (id === contentRequest) box.replaceChildren(el("p", e instanceof TypeError ? "Your session ended. Reload the page to sign in again." : e.message, "muted"));
    return;
  }
  if (id !== contentRequest) return; // another note was opened meanwhile
  $("note-warning").hidden = data.trusted !== false;
  box.replaceChildren(...renderBlocks(parseNote(String(data.content ?? ""))));
}

/** Finds the node a [[wikilink]] points to: by path, file name or title. */
function resolveWiki(target) {
  const t = target.toLowerCase().replace(/\.md$/, "");
  return G.nodes.findIndex((n) => {
    const id = n.id.toLowerCase().replace(/\.md$/, "");
    return id === t || id.endsWith(`/${t}`) || n.title.toLowerCase() === t;
  });
}

function renderInline(tokens) {
  return tokens.map((tok) => {
    if (tok.t === "text") return document.createTextNode(tok.v);
    if (tok.t === "strong") return el("strong", tok.v);
    if (tok.t === "em") return el("em", tok.v);
    if (tok.t === "code") return el("code", tok.v);
    if (tok.t === "link") {
      const a = el("a", tok.v);
      a.href = tok.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }
    const j = resolveWiki(tok.target);
    if (j < 0) return el("span", tok.v, "wiki missing");
    const a = el("a", tok.v, "wiki");
    a.href = "#";
    a.addEventListener("click", (e) => { e.preventDefault(); select(j); });
    return a;
  });
}

function renderBlocks(blocks) {
  if (!blocks.length) return [el("p", "This note is empty.", "muted")];
  return blocks.map((b) => {
    if (b.t === "code") return el("pre", b.v);
    if (b.t === "hr") return el("hr");
    const tag = b.t === "h" ? `h${Math.min(b.level + 2, 6)}` : b.t === "li" ? "div" : b.t === "quote" ? "blockquote" : "p";
    const e = el(tag, undefined, b.t === "li" ? `li${b.ordered ? " ordered" : ""}` : undefined);
    if (b.t === "li") {
      e.style.paddingLeft = `${14 + b.depth * 14}px`;
      e.append(el("span", b.checked === null ? "•" : b.checked ? "☑" : "☐", "bullet"));
    }
    e.append(...renderInline(b.inline));
    return e;
  });
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function item(text, onClick, color, count) {
  const li = el("li");
  if (color) {
    const dot = el("span", undefined, "dot");
    dot.style.background = `#${color.getHexString()}`;
    li.append(dot);
  }
  li.append(document.createTextNode(text));
  if (count !== undefined) li.append(el("span", String(count), "n"));
  li.addEventListener("click", onClick);
  return li;
}

function fillAnalysis() {
  const t = (i) => G.nodes[i].title;
  const updated = G.generated ? new Date(G.generated).toLocaleString() : "unknown";
  $("overview").textContent =
    `${coreCount()} notes (+${G.nodes.length - coreCount()} journal, sessions and sources), ${G.links.length} links, ${G.communities.filter((c) => c.size > 1).length} nebulae. ` +
    `Updated ${updated}.${G.sample ? " Sample data, not your vault." : ""}`;
  $("communities").replaceChildren(
    ...G.communities.filter((c) => c.size > 1).slice(0, 15).map((c) => item(c.label, () => visitNebula(c.id), communityColor(c.id), c.size)),
  );
  $("bridges").replaceChildren(...bridges(G.nodes, 10).map((b) => item(t(b.i), () => select(b.i))));
  const lvm = linksVersusMeaning(G, posMeaning, 8);
  $("suggested").replaceChildren(
    ...(lvm.suggested.length ? lvm.suggested.map((l) => item(`${t(l.s)} ↔ ${t(l.t)}`, () => { showSuggestions(true); select(l.s); })) : [el("li", "none yet")]),
  );
  $("surprising").replaceChildren(
    ...(lvm.surprising.length ? lvm.surprising.map((l) => item(`${t(l.s)} → ${t(l.t)}`, () => select(l.s))) : [el("li", "not enough links yet")]),
  );
  const loose = orphans(G.nodes, G.neighbors);
  const p = $("orphans");
  p.replaceChildren(document.createTextNode(loose.length ? `${loose.length} ${loose.length === 1 ? "note" : "notes"} without links: ` : "Every note has a link."));
  loose.slice(0, 8).forEach((i, k) => {
    const a = el("a", t(i));
    a.href = "#";
    a.addEventListener("click", (e) => { e.preventDefault(); select(i); });
    p.append(a, document.createTextNode(k < Math.min(loose.length, 8) - 1 ? ", " : loose.length > 8 ? "…" : "."));
  });
}

function showSuggestions(on) {
  suggestLines.visible = on;
  $("suggest").setAttribute("aria-pressed", String(on));
}

function visitNebula(id) {
  const stats = (view === "meaning" ? statsMeaning : statsLinks).get(id);
  if (stats) flyTo(stats.center, Math.max(stats.spread * 4, 90));
}

// ------------------------------------------------------------------ hover label

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let hovered = null, pointerMoved = false, lastPointer = { x: 0, y: 0 };
canvas.addEventListener("pointermove", (e) => {
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  lastPointer = { x: e.clientX, y: e.clientY };
  pointerMoved = true;
});

function pick() {
  raycaster.setFromCamera(pointer, camera);
  raycaster.params.Points.threshold = camera.position.distanceTo(controls.target) * 0.012 + 2;
  const hits = raycaster.intersectObject(stars).filter((h) => born[h.index] <= uniforms.uDay.value && (showLoose || !isLoose(h.index)));
  return hits.length ? hits[0].index : null;
}

let downAt = null;
canvas.addEventListener("pointerdown", (e) => { downAt = { x: e.clientX, y: e.clientY }; userActive(); });
canvas.addEventListener("pointerup", (e) => {
  if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 5) select(pick());
  downAt = null;
});

const label = $("label");

// ------------------------------------------------------------------ fixed labels
// Nebula names and the titles of the most important notes stay on screen. Drawn greedily by
// priority; a label that would overlap one already placed is skipped for that frame.
let fixed = []; // { el, kind: "nebula" | "star", id, priority }
function buildFixedLabels() {
  const layer = $("labels");
  layer.replaceChildren();
  fixed = [];
  const small = coreCount() <= SMALL_VAULT;
  const add = (text, kind, id, priority) => {
    const e = el("div", text, `fixed ${kind}`);
    layer.append(e);
    fixed.push({ el: e, kind, id, priority });
  };
  for (const c of G.communities) {
    if (c.size >= 2 && S.nebulaNames) add(c.label, "nebula", c.id, 1000 + c.size);
  }
  const order = G.nodes.map((n, i) => i).filter((i) => !G.nodes[i].loose).sort((a, b) => (G.nodes[b].pagerank ?? 0) - (G.nodes[a].pagerank ?? 0));
  const stars = small ? order : order.slice(0, S.titles);
  const nebulaNames = new Set(G.communities.filter((c) => c.size >= 2).map((c) => `${c.id}:${c.label}`));
  stars
    .filter((i) => !nebulaNames.has(`${G.nodes[i].community}:${G.nodes[i].title}`)) // the nebula already says it
    .forEach((i, rank) => add(G.nodes[i].title, "star", i, 500 - rank));
  fixed.sort((a, b) => b.priority - a.priority);
}

const projected = new THREE.Vector3();
function placeFixedLabels() {
  const placed = [];
  const stats = view === "meaning" ? statsMeaning : statsLinks;
  const p = current();
  const camDist = camera.position.distanceTo(controls.target);
  for (const f of fixed) {
    let show = true, dy = 0;
    if (f.kind === "nebula") {
      const s = stats.get(f.id);
      if (!s || touring) show = false;
      else {
        projected.set(...s.center);
        dy = -18;
      }
    } else {
      const i = f.id;
      if (born[i] > uniforms.uDay.value || (!showLoose && isLoose(i)) || (selected !== null && i !== selected && !G.neighbors[selected].has(i))) show = false;
      else projected.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      dy = 14;
    }
    if (show) {
      const depth = projected.distanceTo(camera.position);
      projected.project(camera);
      show = projected.z < 1 && Math.abs(projected.x) < 1.05 && Math.abs(projected.y) < 1.05;
      if (show) {
        const x = (projected.x * 0.5 + 0.5) * innerWidth, y = (-projected.y * 0.5 + 0.5) * innerHeight + dy;
        const w = f.el.textContent.length * (f.kind === "nebula" ? 8 : 6.5) + 10, h = f.kind === "nebula" ? 20 : 16;
        const box = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
        show = !placed.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t);
        if (show) {
          placed.push(box);
          f.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
          // Far away labels fade so the nearest ones read first.
          f.el.style.opacity = String(Math.max(0.35, Math.min(1, (camDist * 1.6) / depth)));
        }
      }
    }
    f.el.hidden = !show;
  }
}
function showLabel(text, x, y, nebula = false) {
  label.hidden = false;
  label.textContent = text;
  label.className = nebula ? "nebula" : "";
  label.style.left = `${x}px`;
  label.style.top = `${y}px`;
}

// ------------------------------------------------------------------ tour

let touring = false, tourIndex = 0, tourNext = 0, idleSince = performance.now();
function fixedHoverHide(i) {
  for (const f of fixed) if (f.kind === "star" && f.id === i) f.el.hidden = true; // the hover label shows it
}

function setTour(on) {
  touring = on;
  $("tour").setAttribute("aria-pressed", String(on));
  if (on) { tourNext = 0; select(null, false); }
  else label.hidden = true;
}
function stepTour(now) {
  if (!touring) {
    if (S.idleTour > 0 && now - idleSince > S.idleTour * 1000) setTour(true);
    return;
  }
  const list = G.communities.filter((c) => c.size > 1).slice(0, 10);
  if (!list.length) return setTour(false);
  if (now >= tourNext) {
    const c = list[tourIndex++ % list.length];
    visitNebula(c.id);
    tourNext = now + 7000;
    label.dataset.community = String(c.id);
  }
  const id = Number(label.dataset.community);
  const stats = (view === "meaning" ? statsMeaning : statsLinks).get(id);
  const c = G.communities.find((x) => x.id === id);
  if (stats && c) {
    const v = new THREE.Vector3(...stats.center).project(camera);
    if (v.z < 1) showLabel(c.label, (v.x * 0.5 + 0.5) * innerWidth, (-v.y * 0.5 + 0.5) * innerHeight - stats.spread, true);
  }
}
function userActive() {
  idleSince = performance.now();
  if (touring) setTour(false);
}
addEventListener("keydown", userActive);
canvas.addEventListener("wheel", userActive, { passive: true });

// ------------------------------------------------------------------ timeline

let firstDay = null, lastDay = null, playing = false, playStart = 0;
const growthData = { weeks: [] };

function setDay(day) {
  uniforms.uDay.value = day;
  $("day").value = String(day);
  $("day-label").textContent = firstDay === null ? "" : dayLabel(day);
  nebulaVisibility(day);
  drawGrowth();
}

function drawGrowth() {
  const c = $("growth");
  if (!c || !growthData.weeks.length) return;
  const w = (c.width = c.clientWidth * devicePixelRatio), h = (c.height = 40 * devicePixelRatio);
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  const max = growthData.weeks.at(-1).total || 1, span = Math.max(lastDay - firstDay, 1);
  g.beginPath();
  g.moveTo(0, h);
  for (const wk of growthData.weeks) g.lineTo(((wk.start - firstDay) / span) * w, h - (wk.total / max) * (h - 14 * devicePixelRatio));
  g.lineTo(w, h - (h - 14 * devicePixelRatio));
  g.lineTo(w, h);
  g.closePath();
  g.fillStyle = "rgba(120,160,255,0.22)";
  g.fill();
  const x = ((uniforms.uDay.value - firstDay) / span) * w;
  g.fillStyle = "rgba(160,210,255,0.9)";
  g.fillRect(x - devicePixelRatio, 0, 2 * devicePixelRatio, h);
}

function setupTimeline() {
  const b = birthDays(G.nodes);
  firstDay = b.first;
  lastDay = b.last;
  if (firstDay === null) {
    $("timeline").hidden = true;
    uniforms.uDay.value = 1e9;
    return;
  }
  Object.assign(growthData, growth(G.nodes));
  const slider = $("day");
  slider.min = String(firstDay);
  slider.max = String(lastDay);
  slider.addEventListener("input", () => { playing = false; $("play").textContent = "▶"; setDay(Number(slider.value)); });
  $("play").addEventListener("click", () => {
    playing = !playing;
    $("play").textContent = playing ? "❚❚" : "▶";
    if (playing) {
      if (uniforms.uDay.value >= lastDay) setDay(firstDay);
      playStart = performance.now() - ((uniforms.uDay.value - firstDay) / Math.max(lastDay - firstDay, 1)) * S.playSeconds * 1000;
    }
  });
  setDay(lastDay);
}

function stepTimeline(now) {
  if (!playing) return;
  const t = Math.min(1, (now - playStart) / (S.playSeconds * 1000));
  setDay(Math.round(firstDay + t * (lastDay - firstDay)));
  if (t >= 1) { playing = false; $("play").textContent = "▶"; }
}

// ------------------------------------------------------------------ search

let results = [], active = -1;
function renderResults() {
  $("results").replaceChildren(
    ...results.map((i, k) => {
      const li = item(G.nodes[i].title, () => { select(i); clearSearch(); });
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(k === active));
      return li;
    }),
  );
}
function clearSearch() {
  $("search").value = "";
  results = [];
  renderResults();
}
$("search").addEventListener("input", (e) => {
  results = searchTitles(G.nodes, e.target.value);
  active = results.length ? 0 : -1;
  renderResults();
});
$("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") active = Math.min(active + 1, results.length - 1);
  else if (e.key === "ArrowUp") active = Math.max(active - 1, 0);
  else if (e.key === "Enter" && active >= 0) { select(results[active]); clearSearch(); return; }
  else if (e.key === "Escape") return clearSearch();
  else return;
  e.preventDefault();
  renderResults();
});

// ------------------------------------------------------------------ settings panel

function applySettings(key) {
  controls.autoRotate = S.rotate > 0;
  controls.autoRotateSpeed = S.rotate;
  bloom.strength = S.glow;
  bloom.radius = S.glowRadius;
  bloom.threshold = S.glowThreshold;
  uniforms.uStarSize.value = S.starSize;
  uniforms.uTwinkle.value = S.twinkle;
  uniforms.uBrightness.value = S.brightness;
  backgroundMaterial.opacity = S.background;
  linkLines.material.uniforms.uOpacity.value = S.links;
  suggestLines.material.uniforms.uOpacity.value = S.suggestions;
  nebulaVisibility(uniforms.uDay.value);
  if (key === undefined || key === "titles" || key === "nebulaNames") buildFixedLabels();
}

function setupSettings() {
  const body = $("settings-body");
  const inputs = new Map();
  const show = (s, v) => (s.step >= 1 ? String(v) : v.toFixed(s.step < 0.1 ? 2 : 1));
  let group = null;
  for (const s of settings.SETTINGS) {
    if (s.group !== group) {
      group = s.group;
      body.append(el("h2", group));
    }
    const row = el("label", undefined, "setting");
    const name = el("span", s.label);
    const out = el("output", show(s, S[s.key]));
    const input = document.createElement("input");
    Object.assign(input, { type: "range", min: String(s.min), max: String(s.max), step: String(s.step), value: String(S[s.key]) });
    input.addEventListener("input", () => {
      S[s.key] = Number(input.value);
      out.textContent = show(s, S[s.key]);
      applySettings(s.key);
      settings.save(globalThis.localStorage, S);
    });
    inputs.set(s.key, { input, out, s });
    row.append(name, out, input);
    body.append(row);
  }
  $("settings-reset").addEventListener("click", () => {
    Object.assign(S, settings.defaults(reducedMotion));
    settings.clear(globalThis.localStorage);
    for (const { input, out, s } of inputs.values()) {
      input.value = String(S[s.key]);
      out.textContent = show(s, S[s.key]);
    }
    applySettings();
  });
  const setOpen = (on) => {
    $("settings").hidden = !on;
    $("settings-toggle").setAttribute("aria-pressed", String(on));
  };
  $("settings-toggle").addEventListener("click", () => setOpen($("settings").hidden));
  $("settings-close").addEventListener("click", () => setOpen(false));
  return setOpen;
}

// ------------------------------------------------------------------ main loop

const clock = new THREE.Clock();
function frame(now) {
  const dt = Math.min(clock.getDelta(), 0.1);
  uniforms.uTime.value += dt;
  if (mix !== mixTo) {
    const t = Math.min(1, (now - mixStart) / 1800);
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    mix = mixFrom + (mixTo - mixFrom) * e;
    if (t >= 1) mix = mixTo;
    applyMix(mix);
  }
  for (const neb of nebulae.values()) neb.points.rotation.y += neb.spin * S.spin * dt;
  stepTimeline(now);
  stepTour(now);
  stepFlight(now);
  stepComets(dt, current(), uniforms.uDay.value);
  controls.update();
  if (!touring && pointerMoved) {
    pointerMoved = false;
    if (hovered !== null) fixedHoverHide(hovered);
    hovered = pick();
    if (hovered !== null) showLabel(G.nodes[hovered].title, lastPointer.x, lastPointer.y);
    else label.hidden = true;
    canvas.style.cursor = hovered !== null ? "pointer" : "";
  }
  placeFixedLabels();
  if (hovered !== null) fixedHoverHide(hovered);
  composer.render();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ start

async function main() {
  let graph;
  try {
    graph = await loadGraph();
  } catch (e) {
    $("loading").textContent = e instanceof TypeError ? "Your session ended. Reload the page to sign in again." : e.message;
    return;
  }
  G = prepare(graph);
  colors = new Map();
  born = birthDays(G.nodes).days.map((d) => (d === null ? NEVER : d));
  looseNow = G.nodes.map((n) => (n.loose ? 1 : 0));
  posLinks = placeLoose(G.nodes, G.links, linkLayout(G.nodes, G.links, G.communities));
  posMeaning = semanticLayout(G.nodes);
  statsLinks = communityStats(G.nodes, posLinks);
  statsMeaning = communityStats(G.nodes, posMeaning);

  backgroundStars();
  buildNebulae();
  buildStars();
  linkLines = buildLines(G.links, S.links);
  suggestLines = buildLines(G.suggested, S.suggestions, new THREE.Color(0.55, 0.95, 1.0));
  suggestLines.visible = false;
  buildComets();
  applyMix(0);
  scheduleArrivals();
  setupTimeline();
  fillAnalysis();
  buildFixedLabels();

  camera.position.set(0.5, 0.3, 0.9).multiplyScalar(4000);
  overview(statsLinks, 2600); // a slow approach from deep space
  if (!G.nodes.some((n) => n.semantic)) $("view").disabled = true;

  $("view").addEventListener("click", () => setView(view === "links" ? "meaning" : "links"));
  $("suggest").addEventListener("click", () => showSuggestions(!suggestLines.visible));
  $("loose").addEventListener("click", () => {
    showLoose = !showLoose;
    uniforms.uShowLoose.value = showLoose ? 0.8 : 0;
    $("loose").setAttribute("aria-pressed", String(showLoose));
  });
  $("tour").addEventListener("click", () => setTour(!touring));
  $("note-close").addEventListener("click", () => select(null));
  const setSettingsOpen = setupSettings();
  let panelShown = !matchMedia("(max-width: 720px)").matches; // closed by default on phones
  const setPanel = (on) => {
    panelShown = on;
    $("analysis").classList.toggle("hidden", !on);
    $("analysis").classList.toggle("shown", on);
    $("panel-toggle").setAttribute("aria-pressed", String(on));
  };
  setPanel(panelShown);
  $("panel-toggle").addEventListener("click", () => setPanel(!panelShown));
  addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "Escape") { if (!$("settings").hidden) setSettingsOpen(false); else select(null); }
    if (e.key === "Home") overview(view === "meaning" ? statsMeaning : statsLinks);
    if (e.key === "/") { e.preventDefault(); $("search").focus(); }
  });

  $("loading").remove();
  resize();
  requestAnimationFrame(frame);
}

main();
