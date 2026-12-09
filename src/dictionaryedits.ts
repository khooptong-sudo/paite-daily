
import { allEntryKeys, entryByKey, fold, forgetGlossaryCache, slugOf, type Sense, type Word } from "./dictionary";
import { CC_BY, recordConsent, TERMS } from "./consent";
import { json, type Contributor, type Env } from "./types";

// Fixing the dictionary. The app's word list (src/dictionary.json) stays as it came; reviewers lay their
// corrections over it (D1 dictionary_edits, migration 0054): an entry's meanings rewritten, or the entry
// hidden. Visitors suggest corrections on a word page (POST /api/dictionary/fix → dictionary_fixes); reviewers
// apply or dismiss them on /review, and tidy entries the app ran together ("Tui, Tuisik v. Tuibuak adj. …").

export type Edit = { entry: string; head: string; senses: Sense[]; hidden: number };

let cache: { at: number; edits: Map<string, Edit> } | null = null;
/** Every reviewer's edit, kept for a minute per worker (edits are rare; searches are not). */
export async function loadEdits(env: Env, now = Date.now()): Promise<Map<string, Edit>> {
  if (cache && now - cache.at < 60_000) return cache.edits;
  const { results } = await env.DB.prepare("SELECT entry, head, senses, hidden FROM dictionary_edits").all<{ entry: string; head: string; senses: string; hidden: number }>();
  const edits = new Map<string, Edit>();
  for (const r of results) { try { edits.set(r.entry, { entry: r.entry, head: r.head, senses: JSON.parse(r.senses) as Sense[], hidden: r.hidden }); } catch { /* a broken row is skipped */ } }
  cache = { at: now, edits };
  return edits;
}
export const forgetEdits = () => { cache = null; };

/** Words with reviewers' edits laid over them; hidden entries are left out. */
export function applyEdits<T extends Word>(words: T[], edits: Map<string, Edit>): T[] {
  if (!edits.size) return words;
  const out: T[] = [];
  for (const w of words) {
    const e = w.key ? edits.get(w.key) : undefined;
    if (!e) { out.push(w); continue; }
    if (e.hidden) continue;
    out.push({ ...w, head: e.head, slug: slugOf(e.head), senses: e.senses });
  }
  return out;
}

/** Edited entries that match a query through their new wording (the bundled index only knows the old one). */
export function matchEdits(edits: Map<string, Edit>, q: string, skip: Set<string>): (Word & { rank: number })[] {
  const out: (Word & { rank: number })[] = [];
  for (const e of edits.values()) {
    if (e.hidden || skip.has(e.entry)) continue;
    const head = ` ${fold(e.head)} `, text = e.senses.map((s) => ` ${fold(s.text)} `).join("|");
    const r = fold(e.head) === q ? 0 : head.includes(` ${q}`) ? 2 : text.includes(` ${q}`) ? 3 : -1;
    if (r < 0) continue;
    const lang = e.entry.startsWith("pck|") ? "pck" as const : "en" as const;
    out.push({ head: e.head, lang, slug: slugOf(e.head), senses: e.senses, from: "dictionary", key: e.entry, rank: r });
  }
  return out;
}

/** One meaning per line, "meaning | part of speech" (the part is optional). */
export function parseSenses(text: unknown): Sense[] | null {
  if (typeof text !== "string" || text.length > 4000) return null;
  const senses: Sense[] = [];
  for (const raw of text.normalize("NFC").split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim().replace(/^\d+[.)]\s*/, "");
    if (!line) continue;
    const [t, type] = line.split(/\s*\|\s*/);
    if (!t || t.length > 300) return null;
    senses.push({ text: t, type: type ? type.slice(0, 40) : null });
  }
  return senses.length && senses.length <= 30 ? senses : null;
}
export const sensesText = (senses: Sense[]) => senses.map((s) => (s.type ? `${s.text} | ${s.type}` : s.text)).join("\n");

/** An entry the app ran together: parts of speech inside a meaning ("Tuisik v. Tuibuak adj."), or a very long meaning. */
export function isMessy(w: Word): boolean {
  return w.senses.some((s) => /(^|\s)(n|v|adj|adv|pro|prep|conj|intj)\.(\s|$)/i.test(s.text) || s.text.length > 160);
}

/** The entry as readers see it now: the reviewer's edit if there is one, else the bundled entry. */
export async function currentEntry(env: Env, key: string): Promise<(Word & { edited: boolean; hidden: boolean }) | null> {
  const base = entryByKey(key);
  if (!base) return null;
  const e = (await loadEdits(env)).get(key);
  return e ? { ...base, head: e.head, slug: slugOf(e.head), senses: e.senses, edited: true, hidden: !!e.hidden } : { ...base, edited: false, hidden: false };
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, max) : "");

/** POST /api/dictionary/fix: a visitor suggests a correction to one entry. At most 20 a day per phone. */
export async function submitFix(env: Env, phoneId: string, b: Record<string, unknown>, now: number, who?: Contributor): Promise<Response> {
  const entry = str(b.entry, 200), suggestion = typeof b.suggestion === "string" ? b.suggestion.normalize("NFC").trim().slice(0, 2000) : "";
  if (!entryByKey(entry) || suggestion.length < 2) return json({ error: "bad_request" }, 400);
  const day = await env.DB.prepare("SELECT count(*) AS n FROM dictionary_fixes WHERE phone_id = ?1 AND created_at > ?2").bind(phoneId, now - 86_400_000).first<{ n: number }>();
  if ((day?.n ?? 0) >= 20) return json({ error: "too_many" }, 429);
  const head = entryByKey(entry)!.head;
  const name = who ? who.name : str(b.name, 60) || null;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO dictionary_fixes (entry, head, suggestion, note, name, phone_id, created_at, writer_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
      .bind(entry, head, suggestion, str(b.note, 300) || null, name, phoneId, now, who?.writerId ?? null),
    recordConsent(env, { kind: "dictionary_fix", who: who ? "writer:" + who.writerId : "phone:" + phoneId, whoName: name, licence: CC_BY, terms: TERMS.notice, method: "notice", at: now }),
  ]);
  return json({ ok: true });
}

/** /review/api/dictionary/*: corrections, the tidy-up queue, editing an entry, adding a missed word. */
export async function handleDictionaryReview(req: Request, env: Env, email: string, sub: string, b: Record<string, unknown>, now: number): Promise<Response | null> {
  const q = new URL(req.url).searchParams;
  if (sub === "/fixes" && req.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, entry, head, suggestion, note, name, created_at FROM dictionary_fixes WHERE status = 'pending' ORDER BY id LIMIT 50").all<{ id: number; entry: string; head: string; suggestion: string; note: string | null; name: string | null; created_at: number }>();
    const out = [];
    for (const f of results) { const cur = await currentEntry(env, f.entry); out.push({ ...f, current: cur ? sensesText(cur.senses) : "", lang: cur?.lang ?? null, slug: cur?.slug ?? slugOf(f.head) }); }
    return json({ fixes: out });
  }
  if (sub === "/fixes/decide" && req.method === "POST") {
    const id = Number(b.id);
    const f = Number.isInteger(id) ? await env.DB.prepare("SELECT id, entry, head FROM dictionary_fixes WHERE id = ?1 AND status = 'pending'").bind(id).first<{ id: number; entry: string; head: string }>() : null;
    if (!f) return json({ error: "not_found" }, 404);
    if (b.apply === true) {
      const saved = await saveEdit(env, f.entry, b.head, b.senses, false, email, now);
      if (saved) return saved;
    }
    await env.DB.prepare("UPDATE dictionary_fixes SET status = ?2, decided_by = ?3, decided_at = ?4 WHERE id = ?1").bind(f.id, b.apply === true ? "applied" : "dismissed", email, now).run();
    return json({ ok: true });
  }
  if (sub === "/entry" && req.method === "GET") {
    let key = q.get("key") ?? "";
    if (!key && q.get("head")) {
      const f = fold(q.get("head")!);
      key = [`pck|${f}`, `en|${f}`].find((k) => entryByKey(k)) ?? "";
    }
    const cur = key ? await currentEntry(env, key) : null;
    return cur ? json({ key, head: cur.head, lang: cur.lang, slug: cur.slug, senses: sensesText(cur.senses), edited: cur.edited, hidden: cur.hidden }) : json({ error: "not_found" }, 404);
  }
  // The next entry that looks run together and nobody has edited yet, after a given position.
  if (sub === "/messy" && req.method === "GET") {
    const keys = allEntryKeys(), edits = await loadEdits(env, now);
    let total = 0, next: Word | null = null, at = -1;
    const from = Math.max(0, Number(q.get("after") ?? -1) + 1);
    for (let i = 0; i < keys.length; i++) {
      if (edits.has(keys[i])) continue;
      const w = entryByKey(keys[i])!;
      if (!isMessy(w)) continue;
      total++;
      if (!next && i >= from) { next = w; at = i; }
    }
    return json({ total, at, entry: next ? { key: next.key, head: next.head, lang: next.lang, slug: next.slug, senses: sensesText(next.senses) } : null });
  }
  if (sub === "/edit" && req.method === "POST") {
    const key = str(b.key, 200);
    if (!entryByKey(key)) return json({ error: "not_found" }, 404);
    return (await saveEdit(env, key, b.head, b.senses, b.hidden === true, email, now)) ?? json({ ok: true });
  }
  // A word people searched for and did not find, added straight to the community word list.
  if (sub === "/misses/add" && req.method === "POST") {
    const paite = str(b.paite, 60), english = str(b.english, 120), note = str(b.note, 200) || null, miss = str(b.q, 80);
    if (!paite || !english) return json({ error: "bad_request" }, 400);
    await env.DB.prepare("INSERT OR IGNORE INTO glossary (paite, english, note, source, reviewed_by) VALUES (?1, ?2, ?3, 'contributed', ?4)").bind(paite, english, note, email).run();
    forgetGlossaryCache();
    if (miss) await env.DB.prepare("UPDATE dictionary_misses SET done = 1 WHERE q = ?1").bind(fold(miss)).run();
    return json({ ok: true });
  }
  return null;
}

/** Saves a reviewer's version of an entry; returns an error response, or null when saved. */
async function saveEdit(env: Env, key: string, headIn: unknown, sensesIn: unknown, hidden: boolean, email: string, now: number): Promise<Response | null> {
  const base = entryByKey(key)!;
  const head = str(headIn, 120) || base.head;
  const senses = hidden ? base.senses : parseSenses(sensesIn);
  if (!senses) return json({ error: "bad_senses" }, 400);
  await env.DB.prepare(
    `INSERT INTO dictionary_edits (entry, head, senses, hidden, edited_by, edited_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (entry) DO UPDATE SET head = excluded.head, senses = excluded.senses, hidden = excluded.hidden, edited_by = excluded.edited_by, edited_at = excluded.edited_at`,
  ).bind(key, head, JSON.stringify(senses), hidden ? 1 : 0, email, now).run();
  forgetEdits();
  return null;
}
