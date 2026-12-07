import type { Env } from "./env";
import { callHome, callHomeRaw, HomeOffline } from "./home";

const PAGE = 25; // notes per request: keeps JSON parsing well inside the free plan's CPU budget
const PAGES_PER_RUN = 4;
const PRUNE_EVERY_MS = 6 * 3600 * 1000;
const GRAPH_EVERY_MS = 3600 * 1000;

interface MirrorPage {
  notes: { path: string; title: string; description: string; trusted: boolean; mtime: number; content: string }[];
  next: string | null;
  done: boolean;
}

async function getMeta(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?1").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

function setMeta(env: Env, key: string, value: string): D1PreparedStatement {
  return env.DB.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, value);
}

/** Sends captures queued while home was offline to the vault inbox. */
export async function deliverCaptures(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id, text, source, created_at FROM captures WHERE delivered_at IS NULL ORDER BY id LIMIT 20",
  ).all<{ id: number; text: string; source: string | null; created_at: string }>();
  let sent = 0;
  for (const c of results) {
    const source = `cloud queue ${c.created_at}${c.source ? `, ${c.source}` : ""}`;
    await callHome(env, "/api/capture", { body: { text: c.text, source } });
    await env.DB.prepare("UPDATE captures SET delivered_at = ?1 WHERE id = ?2").bind(new Date().toISOString(), c.id).run();
    sent++;
  }
  return sent;
}

/** Copies notes changed since the last run into D1, a few pages per run. */
export async function pullNotes(env: Env): Promise<number> {
  let cursor = await getMeta(env, "mirror_cursor");
  let copied = 0;
  for (let i = 0; i < PAGES_PER_RUN; i++) {
    const query: Record<string, string> = { limit: String(PAGE) };
    if (cursor) query.after = cursor;
    const page = await callHome<MirrorPage>(env, "/api/mirror", { query });
    const stmts: D1PreparedStatement[] = [];
    for (const n of page.notes) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO notes (path, title, description, trusted, mtime, content) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT(path) DO UPDATE SET title = excluded.title, description = excluded.description,
             trusted = excluded.trusted, mtime = excluded.mtime, content = excluded.content`,
        ).bind(n.path, n.title, n.description, n.trusted ? 1 : 0, n.mtime, n.content),
        env.DB.prepare("DELETE FROM notes_fts WHERE path = ?1").bind(n.path),
        env.DB.prepare("INSERT INTO notes_fts (path, title, description, content) VALUES (?1, ?2, ?3, ?4)")
          .bind(n.path, n.title, n.description, n.content),
      );
    }
    if (page.next) {
      stmts.push(setMeta(env, "mirror_cursor", page.next));
      cursor = page.next;
    }
    if (stmts.length) await env.DB.batch(stmts); // one transaction: notes and cursor move together
    copied += page.notes.length;
    if (page.done) break;
  }
  return copied;
}

/** Drops one note from the D1 mirror (after the delete tool moved it to the trash). */
export async function dropNote(env: Env, path: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notes WHERE path = ?1").bind(path),
    env.DB.prepare("DELETE FROM notes_fts WHERE path = ?1").bind(path),
  ]);
}

/** Drops notes deleted or renamed in the vault. */
export async function pruneNotes(env: Env, force = false): Promise<number> {
  const last = Number((await getMeta(env, "pruned_at")) ?? 0);
  if (!force && Date.now() - last < PRUNE_EVERY_MS) return 0;
  const { paths } = await callHome<{ paths: string[] }>(env, "/api/paths");
  const keep = new Set(paths);
  const { results } = await env.DB.prepare("SELECT path FROM notes").all<{ path: string }>();
  const gone = results.map((r) => r.path).filter((p) => !keep.has(p));
  const stmts = gone.flatMap((p) => [
    env.DB.prepare("DELETE FROM notes WHERE path = ?1").bind(p),
    env.DB.prepare("DELETE FROM notes_fts WHERE path = ?1").bind(p),
  ]);
  stmts.push(setMeta(env, "pruned_at", String(Date.now())));
  await env.DB.batch(stmts);
  return gone.length;
}

/**
 * Copies graph.json from home into GRAPH_KV, at most once per `everyMs`. The galaxy Worker
 * reads it from there, so it keeps working while home is offline and never sees note text.
 */
export async function refreshGraph(env: Env, everyMs = GRAPH_EVERY_MS): Promise<boolean> {
  if (!env.GRAPH_KV) return false;
  const last = Number((await env.GRAPH_KV.get("graph_at")) ?? 0);
  if (Date.now() - last < everyMs) return false;
  const res = await callHomeRaw(env, "/api/graph");
  await env.GRAPH_KV.put("graph.json", res);
  await env.GRAPH_KV.put("graph_at", String(Date.now()));
  return true;
}

/** Cron entry point: deliver the queue first, then refresh the mirror. Quiet if home is offline. */
export async function scheduled(env: Env): Promise<void> {
  try {
    const delivered = await deliverCaptures(env);
    const copied = await pullNotes(env);
    const pruned = await pruneNotes(env);
    const graph = await refreshGraph(env);
    console.log(JSON.stringify({ job: "mirror", delivered, copied, pruned, graph }));
  } catch (e) {
    if (e instanceof HomeOffline) {
      console.log(JSON.stringify({ job: "mirror", home: "offline", reason: e.message }));
      return;
    }
    throw e;
  }
}
