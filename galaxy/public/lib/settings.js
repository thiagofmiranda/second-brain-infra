// Interface settings of the galaxy: what can be tuned, defaults, and saving them in this
// browser only (localStorage). Pure functions, so they can be tested without a page.

export const STORAGE_KEY = "galaxy.settings.v1";

/**
 * Each setting: key, group, label, min, max, step, default value. `motion: true` marks
 * settings that default to 0 when the system asks for reduced motion.
 */
export const SETTINGS = [
  { key: "rotate", group: "Motion", label: "Rotation speed", min: 0, max: 3, step: 0.05, value: 0.25, motion: true },
  { key: "flight", group: "Motion", label: "Camera flight time (s)", min: 0.3, max: 5, step: 0.1, value: 1.4 },
  { key: "comets", group: "Motion", label: "Comets", min: 0, max: 80, step: 1, value: 36, motion: true },
  { key: "cometSpeed", group: "Motion", label: "Comet speed", min: 0.2, max: 4, step: 0.1, value: 1 },
  { key: "twinkle", group: "Motion", label: "Twinkle", min: 0, max: 2.5, step: 0.05, value: 1 },
  { key: "spin", group: "Motion", label: "Nebula spin", min: 0, max: 10, step: 0.5, value: 1 },
  { key: "playSeconds", group: "Motion", label: "Timeline play (s)", min: 5, max: 120, step: 1, value: 20 },
  { key: "idleTour", group: "Motion", label: "Tour after idle (s, 0 = never)", min: 0, max: 600, step: 10, value: 90, motion: true },

  { key: "glow", group: "Light", label: "Glow strength", min: 0, max: 3, step: 0.05, value: 0.85 },
  { key: "glowRadius", group: "Light", label: "Glow radius", min: 0, max: 1.5, step: 0.05, value: 0.5 },
  { key: "glowThreshold", group: "Light", label: "Glow threshold", min: 0, max: 1, step: 0.01, value: 0.2 },
  { key: "starSize", group: "Light", label: "Star size", min: 0.3, max: 3, step: 0.05, value: 1 },
  { key: "brightness", group: "Light", label: "Star brightness", min: 0.2, max: 3, step: 0.05, value: 1 },
  { key: "nebula", group: "Light", label: "Nebula intensity", min: 0, max: 4, step: 0.05, value: 1 },
  { key: "background", group: "Light", label: "Background stars", min: 0, max: 1, step: 0.05, value: 0.7 },

  { key: "links", group: "Lines and labels", label: "Link opacity", min: 0, max: 0.6, step: 0.01, value: 0.07 },
  { key: "suggestions", group: "Lines and labels", label: "Suggestion opacity", min: 0, max: 1, step: 0.05, value: 0.5 },
  { key: "titles", group: "Lines and labels", label: "Fixed note titles", min: 0, max: 60, step: 1, value: 8 },
  { key: "nebulaNames", group: "Lines and labels", label: "Nebula names (0 = off)", min: 0, max: 1, step: 1, value: 1 },
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

export function defaults(reducedMotion = false) {
  return Object.fromEntries(SETTINGS.map((s) => [s.key, reducedMotion && s.motion ? 0 : s.value]));
}

/** Keeps known keys only, as finite numbers clamped to their range and snapped to the step. */
export function sanitize(raw, reducedMotion = false) {
  const out = defaults(reducedMotion);
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const s = BY_KEY.get(k);
    if (!s || typeof v !== "number" || !Number.isFinite(v)) continue;
    const snapped = s.min + Math.round((Math.min(s.max, Math.max(s.min, v)) - s.min) / s.step) * s.step;
    out[k] = Number(Math.min(s.max, snapped).toFixed(6));
  }
  return out;
}

export function load(storage, reducedMotion = false) {
  try {
    return sanitize(JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null"), reducedMotion);
  } catch {
    return defaults(reducedMotion);
  }
}

export function save(storage, values) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(values));
  } catch {
    // private mode or full storage: the settings still apply for this visit
  }
}

export function clear(storage) {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // nothing saved
  }
}
