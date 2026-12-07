import { publicReviewerNames } from "./access";
import { recordConsent } from "./consent";
import { esc } from "./contributors";
import { bibEsc, longDate, MONTHS, shell, SITE, slugify } from "./kbarticle";
import { searchChunks } from "./kb";
import { KNOWN } from "./places";
import { hideContacts } from "./privacy";
import { pwId } from "./pwid";
import { cleanText, isId } from "./text";
import { json, type Env } from "./types";

// Linked places, clans and people (plan 035, Build A). Every fact carries its own source passage; facts that
// disagree are all shown. A new page goes live when a second reviewer approves it. Removal hides, never deletes.

export type EType = "place" | "clan" | "person";
export const TYPES: EType[] = ["place", "clan", "person"];
type Prop = { label: string; kind: "text" | "year" | "coords" | "entity"; ref?: EType[] };
const ALSO: Prop = { label: "Also called", kind: "text" };
const ent = (label: string, ...ref: EType[]): Prop => ({ label, kind: "entity", ref });
export const PROPS: Record<EType, Record<string, Prop>> = {
  place: { also_called: ALSO, located_in: ent("Located in", "place"), coordinates: { label: "Coordinates", kind: "coords" }, founded: { label: "Founded", kind: "year" }, founded_by: ent("Founded by", "person", "clan"), part_of: ent("Part of", "place"), veng_of: ent("Veng of", "place") },
  clan: { also_called: ALSO, part_of: ent("Part of", "clan"), origin_place: ent("Origin place", "place"), ancestor: ent("Ancestor", "person") },
  person: { also_called: ALSO, clan: ent("Clan", "clan"), born: { label: "Born", kind: "year" }, died: { label: "Died", kind: "year" }, born_in: ent("Born in", "place"), lived_in: ent("Lived in", "place"), known_for: { label: "Known for", kind: "text" } },
};
// A living person: a birth year at most, never where they were born or live, never a death.
const NOT_LIVING = new Set(["died", "born_in", "lived_in"]);
const PLURAL: Record<EType, string> = { place: "places", clan: "clans", person: "people" };
const TITLE: Record<EType, string> = { place: "Places", clan: "Clans", person: "People" };
export const CONSENT_TERMS = "I agree this page about me may be shown on the Paite Wiki, with only the facts and sources listed on it.";

type Raw = { id: number; type: EType; name: string; slug: string; alt_names: string; summary: string | null; status: string; living: number; consent_id: number | null; created_by: string; published_by: string | null; published_at: number | null; created_at: number; updated_at: number };
type Fail = { error: string; message?: string };
const marks = (ids: unknown[], from = 1) => ids.map((_, i) => `?${i + from}`).join(",");
const alts = (r: Raw): string[] => JSON.parse(r.alt_names);

// ---- facts ----

type Fact = {
  id: number; entityId: number; prop: string; text: string | null; year: number | null; yearEnd: number | null; lat: number | null; lng: number | null;
  chunk: number; source: number; sourceTitle: string; locator: string | null; note: string | null; addedBy: string; at: number;
  removedAt: number | null; removedBy: string | null; removedReason: string | null;
  value: { id: number; type: EType; slug: string; name: string; status: string } | null;
};
const FACT_SQL = `SELECT st.id, st.entity_id AS entityId, st.prop, st.value_text AS text, st.value_year AS year, st.value_year_end AS yearEnd, st.lat, st.lng, st.chunk_id AS chunk, st.source_id AS source, s.title AS sourceTitle, c.locator, st.note,
  st.added_by AS addedBy, st.created_at AS at, st.removed_at AS removedAt, st.removed_by AS removedBy, st.removed_reason AS removedReason, v.id AS vid, v.type AS vtype, v.slug AS vslug, v.name AS vname, v.status AS vstatus
  FROM kb_statements st JOIN kb_sources s ON s.id = st.source_id JOIN kb_chunks c ON c.id = st.chunk_id LEFT JOIN kb_entities v ON v.id = st.value_entity_id`;

/** Facts of the given entities, by id. Public: live facts whose source is still approved and whose linked page is published. */
async function factsOf(env: Env, ids: number[], pub: boolean): Promise<Map<number, Fact[]>> {
  const out = new Map<number, Fact[]>();
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80);
    const { results } = await env.WIKI.prepare(`${FACT_SQL} WHERE st.entity_id IN (${marks(part)})${pub ? " AND st.removed_at IS NULL AND s.status = 'approved' AND (st.value_entity_id IS NULL OR v.status = 'published')" : ""} ORDER BY st.id`)
      .bind(...part).all<Fact & { vid: number | null; vtype: EType; vslug: string; vname: string; vstatus: string }>();
    for (const r of results) {
      const { vid, vtype, vslug, vname, vstatus, ...f } = r;
      out.set(f.entityId, [...(out.get(f.entityId) ?? []), { ...f, value: vid ? { id: vid, type: vtype, slug: vslug, name: vname, status: vstatus } : null }]);
    }
  }
  return out;
}

// ---- creating and deciding ----

/** The six places Paite Daily already knows, as draft pages with names only (a fact needs a source). Safe to repeat. */
export async function seedPlaces(env: Env, now: number): Promise<void> {
  await env.WIKI.batch(KNOWN.map((k) => env.WIKI.prepare("INSERT OR IGNORE INTO kb_entities (type, name, slug, alt_names, status, created_by, created_at, updated_at) VALUES ('place', ?1, ?2, ?3, 'draft', 'seed', ?4, ?4)")
    .bind(k.name, slugify(k.name), JSON.stringify((k.aka ?? []).map((a) => a[0].toUpperCase() + a.slice(1))), now)));
}

async function consentLive(env: Env, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const { results } = await env.DB.prepare(`SELECT id FROM consents WHERE withdrawn_at IS NULL AND id IN (${marks(ids)})`).bind(...ids).all<{ id: number }>();
  return new Set(results.map((r) => r.id));
}

export async function createEntity(env: Env, b: Record<string, unknown>, who: { email: string }, now: number): Promise<{ id: number } | Fail> {
  const type = TYPES.find((t) => t === b.type);
  const name = cleanText(b.name, 100);
  if (!type || !name) return { error: "bad_request" };
  const altIn = b.altNames === undefined || b.altNames === null ? [] : b.altNames;
  if (!Array.isArray(altIn) || altIn.length > 10) return { error: "bad_request" };
  const altNames = altIn.map((a) => cleanText(a, 100));
  if (altNames.some((a) => !a)) return { error: "bad_request" };
  const summary = b.summary === undefined || b.summary === null || b.summary === "" ? null : cleanText(b.summary, 1000);
  if (b.summary && !summary) return { error: "bad_request" };
  let living = 0, consentId: number | null = null, evidence: string | null = null;
  if (type === "person") {
    if (typeof b.living !== "boolean") return { error: "bad_request" };
    if (b.living) {
      living = 1;
      if (isId(b.consentId)) {
        if (!(await consentLive(env, [b.consentId])).has(b.consentId)) return { error: "consent_required", message: "That consent record does not exist or was withdrawn." };
        consentId = b.consentId;
      } else {
        evidence = cleanText(b.consentEvidence, 500);
        if (!evidence) return { error: "consent_required", message: "A living person needs a consent record: pick one, or say how they agreed." };
      }
    }
  }
  const base = slugify(name);
  let slug = base;
  for (let n = 2; await env.WIKI.prepare("SELECT 1 AS x FROM kb_entities WHERE type = ?1 AND slug = ?2").bind(type, slug).first(); n++) slug = `${base}-${n}`;
  const e = await env.WIKI.prepare("INSERT INTO kb_entities (type, name, slug, alt_names, summary, status, living, consent_id, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, ?8, ?9, ?9) RETURNING id")
    .bind(type, name, slug, JSON.stringify(altNames), summary, living, consentId, who.email, now).first<{ id: number }>();
  if (evidence) {
    const r = await recordConsent(env, { kind: "wiki_person", itemId: e!.id, whoName: name, licence: "permission:person-page-on-paite-wiki", terms: CONSENT_TERMS, method: "reviewer", evidence, recordedBy: who.email, at: now }).run();
    await env.WIKI.prepare("UPDATE kb_entities SET consent_id = ?2 WHERE id = ?1").bind(e!.id, r.meta.last_row_id).run();
  }
  return { id: e!.id };
}

export async function setEntityStatus(env: Env, id: unknown, action: "submit" | "publish" | "return" | "withdraw", who: { email: string; owner: boolean }, now: number): Promise<{ ok: true } | Fail> {
  if (!isId(id)) return { error: "bad_request" };
  const e = await env.WIKI.prepare("SELECT * FROM kb_entities WHERE id = ?1").bind(id).first<Raw>();
  if (!e) return { error: "not_found" };
  const from = action === "submit" ? ["draft"] : action === "publish" ? ["pending"] : action === "return" ? ["pending", "published"] : ["draft", "pending", "published"];
  if (!from.includes(e.status)) return { error: "wrong_status" };
  if (action === "publish") {
    if (!who.owner && e.created_by.toLowerCase() === who.email.toLowerCase()) return { error: "own_submission", message: "You created this page. Another reviewer must approve it." };
    if (e.living && !(e.consent_id && (await consentLive(env, [e.consent_id])).has(e.consent_id))) return { error: "consent_required", message: "This living person has no live consent record." };
    await env.WIKI.prepare("UPDATE kb_entities SET status = 'published', published_by = ?3, published_at = ?2, updated_at = ?2 WHERE id = ?1").bind(id, now, who.email).run();
  } else {
    const to = action === "submit" ? "pending" : action === "return" ? "draft" : "withdrawn";
    await env.WIKI.prepare(`UPDATE kb_entities SET status = '${to}', updated_at = ?2 WHERE id = ?1`).bind(id, now).run();
  }
  return { ok: true };
}

export async function addFact(env: Env, b: Record<string, unknown>, who: { email: string }, now: number): Promise<{ id: number } | Fail> {
  if (!isId(b.entityId)) return { error: "bad_request" };
  const e = await env.WIKI.prepare("SELECT * FROM kb_entities WHERE id = ?1").bind(b.entityId).first<Raw>();
  if (!e) return { error: "not_found" };
  if (e.status === "withdrawn") return { error: "wrong_status" };
  const def = typeof b.prop === "string" && Object.hasOwn(PROPS[e.type], b.prop) ? PROPS[e.type][b.prop] : null;
  if (!def || (e.living && NOT_LIVING.has(b.prop as string))) return { error: "bad_property" };
  // Every fact names the passage it comes from. A page of this wiki's own entities is not a source.
  const src = isId(b.chunkId) ? await env.WIKI.prepare("SELECT c.id, c.source_id AS source FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id WHERE c.id = ?1 AND s.status = 'approved' AND COALESCE(s.site_key, '') NOT LIKE 'entity:%'").bind(b.chunkId).first<{ id: number; source: number }>() : null;
  if (!src) return { error: "source_required", message: "Every fact needs a source passage." };
  const v: { text: string | null; ent: number | null; year: number | null; yearEnd: number | null; lat: number | null; lng: number | null } = { text: null, ent: null, year: null, yearEnd: null, lat: null, lng: null };
  const year = (y: unknown) => Number.isInteger(y) && (y as number) >= 1 && (y as number) <= 2100;
  if (def.kind === "text") {
    v.text = cleanText(b.text, 300);
    if (!v.text) return { error: "bad_value" };
  } else if (def.kind === "year") {
    if (!year(b.year) || (b.yearEnd !== undefined && b.yearEnd !== null && (!year(b.yearEnd) || (b.yearEnd as number) < (b.year as number)))) return { error: "bad_value" };
    v.year = b.year as number;
    v.yearEnd = (b.yearEnd as number | undefined) ?? null;
  } else if (def.kind === "coords") {
    const { lat, lng } = b;
    if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: "bad_value" };
    v.lat = lat; v.lng = lng;
  } else {
    const t = isId(b.valueEntityId) && b.valueEntityId !== e.id ? await env.WIKI.prepare("SELECT type, status FROM kb_entities WHERE id = ?1").bind(b.valueEntityId).first<{ type: EType; status: string }>() : null;
    if (!t || t.status === "withdrawn" || !def.ref!.includes(t.type)) return { error: "bad_value" };
    v.ent = b.valueEntityId as number;
  }
  const note = b.note === undefined || b.note === null || b.note === "" ? null : cleanText(b.note, 300);
  if (b.note && !note) return { error: "bad_request" };
  const r = await env.WIKI.prepare("INSERT INTO kb_statements (entity_id, prop, value_text, value_entity_id, value_year, value_year_end, lat, lng, chunk_id, source_id, note, added_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) RETURNING id")
    .bind(e.id, b.prop, v.text, v.ent, v.year, v.yearEnd, v.lat, v.lng, src.id, src.source, note, who.email, now).first<{ id: number }>();
  await env.WIKI.prepare("UPDATE kb_entities SET updated_at = ?2 WHERE id = ?1").bind(e.id, now).run();
  return { id: r!.id };
}

export async function removeFact(env: Env, b: Record<string, unknown>, who: { email: string }, now: number): Promise<{ ok: true } | Fail> {
  const reason = cleanText(b.reason, 300);
  if (!isId(b.id) || !reason) return { error: "bad_request" };
  const r = await env.WIKI.prepare("UPDATE kb_statements SET removed_at = ?2, removed_by = ?3, removed_reason = ?4 WHERE id = ?1 AND removed_at IS NULL").bind(b.id, now, who.email, reason).run();
  return r.meta.changes ? { ok: true } : { error: "not_found" };
}

// ---- reviewer API (mounted by handleWikiApi) ----

const STATUS: Record<string, number> = { bad_request: 400, bad_property: 400, bad_value: 400, source_required: 400, consent_required: 400, not_found: 404, wrong_status: 409, own_submission: 409 };
const reply = (r: { ok: true } | { id: number } | Fail) => ("error" in r ? json(r, STATUS[r.error] ?? 400) : json(r));

export async function handleEntityApi(env: Env, method: string, sub: string, q: URLSearchParams, b: Record<string, unknown>, who: { email: string; owner: boolean }, now: number): Promise<Response | null> {
  if (!sub.startsWith("/entit")) return null;
  const name = await publicReviewerNames(env);
  if (sub === "/entities" && method === "GET") {
    await seedPlaces(env, now);
    const { results } = await env.WIKI.prepare("SELECT id, type, name, slug, status, living, created_by, updated_at FROM kb_entities ORDER BY type, name COLLATE NOCASE").all<Raw>();
    return json({ entities: results.map((r) => ({ id: r.id, type: r.type, name: r.name, slug: r.slug, status: r.status, living: !!r.living, createdBy: name(r.created_by), updatedAt: r.updated_at, pwId: pwId("E", r.id) })), props: Object.fromEntries(TYPES.map((t) => [t, Object.entries(PROPS[t]).map(([k, p]) => ({ prop: k, label: p.label, kind: p.kind, ref: p.ref ?? null }))])) });
  }
  if (sub === "/entities/find" && method === "GET") {
    const text = (q.get("q") ?? "").trim().toLowerCase().slice(0, 60);
    const types = (q.get("types") ?? "").split(",").filter((t) => TYPES.includes(t as EType));
    if (!text) return json({ entities: [] });
    const like = "%" + text.replace(/[!%_]/g, "!$&") + "%";
    const { results } = await env.WIKI.prepare("SELECT id, type, name, status FROM kb_entities WHERE status <> 'withdrawn' AND (lower(name) LIKE ?1 ESCAPE '!' OR lower(alt_names) LIKE ?1 ESCAPE '!') ORDER BY name COLLATE NOCASE LIMIT 20").bind(like).all<Raw>();
    return json({ entities: results.filter((r) => !types.length || types.includes(r.type)).map((r) => ({ id: r.id, type: r.type, name: r.name, status: r.status })) });
  }
  if (sub === "/entities/passages" && method === "GET") {
    const hits = (await searchChunks(env, [q.get("q") ?? ""], 10)).filter((h) => !/^\/wiki\/(place|clan|person)\//.test(h.url ?? ""));
    return json({ passages: hits.map((h) => ({ chunkId: h.chunkId, sourceId: h.sourceId, title: h.title, locator: h.locator, rights: h.rights, text: h.rights === "index-only" ? null : hideContacts(h.text.slice(0, 300)) })) });
  }
  if (sub === "/entity" && method === "GET") {
    const id = Number(q.get("id"));
    const e = isId(id) ? await env.WIKI.prepare("SELECT * FROM kb_entities WHERE id = ?1").bind(id).first<Raw>() : null;
    if (!e) return json({ error: "not_found" }, 404);
    const facts = (await factsOf(env, [e.id], false)).get(e.id) ?? [];
    return json({ entity: { id: e.id, type: e.type, name: e.name, slug: e.slug, altNames: alts(e), summary: e.summary, status: e.status, living: !!e.living, consentId: e.consent_id, createdBy: name(e.created_by), publishedBy: name(e.published_by), publishedAt: e.published_at, pwId: pwId("E", e.id),
      facts: facts.map(({ addedBy, removedBy, ...f }) => ({ ...f, addedBy: name(addedBy), removedBy: name(removedBy) })) } });
  }
  if (method !== "POST") return null;
  if (sub === "/entities/create") return reply(await createEntity(env, b, who, now));
  const act = /^\/entities\/(submit|publish|return|withdraw)$/.exec(sub);
  if (act) return reply(await setEntityStatus(env, b.id, act[1] as "submit" | "publish" | "return" | "withdraw", who, now));
  if (sub === "/entities/fact") return reply(await addFact(env, b, who, now));
  if (sub === "/entities/fact/remove") return reply(await removeFact(env, b, who, now));
  return null;
}

// ---- public pages ----

/** Published entities a visitor may see: a living person only while their consent stands. */
async function visible(env: Env, type?: EType): Promise<Raw[]> {
  const { results } = await env.WIKI.prepare(`SELECT * FROM kb_entities WHERE status = 'published'${type ? " AND type = ?1" : ""} ORDER BY name COLLATE NOCASE`).bind(...(type ? [type] : [])).all<Raw>();
  const ok = await consentLive(env, results.filter((r) => r.living && r.consent_id).map((r) => r.consent_id!));
  return results.filter((r) => !r.living || (r.consent_id && ok.has(r.consent_id)));
}

const range = (f: Fact) => f.yearEnd && f.yearEnd !== f.year ? `${f.year}–${f.yearEnd}` : String(f.year);
function valueText(f: Fact): string {
  if (f.value) return f.value.name;
  if (f.lat !== null) return `${f.lat}, ${f.lng}`;
  if (f.year !== null) return range(f);
  return f.text ?? "";
}
function valueHtml(f: Fact): string {
  if (f.value) return `<a href="/wiki/${f.value.type}/${esc(f.value.slug)}">${esc(f.value.name)}</a>`;
  if (f.lat !== null) return `<a href="https://www.openstreetmap.org/?mlat=${f.lat}&amp;mlon=${f.lng}#map=12/${f.lat}/${f.lng}" rel="noopener">${f.lat}, ${f.lng}</a>`;
  return esc(hideContacts(valueText(f)));
}

export async function renderEntityPage(env: Env, type: string, slug: string, now = Date.now()): Promise<string | null> {
  const t = TYPES.find((x) => x === type);
  const e = t ? (await visible(env, t)).find((r) => r.slug === slug) : undefined;
  if (!t || !e) return null;
  const facts = (await factsOf(env, [e.id], true)).get(e.id) ?? [];
  const sections = Object.entries(PROPS[t]).map(([prop, def]) => {
    const fs = facts.filter((f) => f.prop === prop);
    if (!fs.length) return "";
    const li = fs.map((f) => `<li>${valueHtml(f)} <span class="whint">Source: <a href="/wiki/source/${pwId("S", f.source)}?p=${f.chunk}#p-${f.chunk}">${esc(f.sourceTitle)}</a>${f.locator ? ` · ${esc(f.locator)}` : ""}${f.note ? ` · ${esc(hideContacts(f.note))}` : ""}</span></li>`).join("\n");
    const differ = new Set(fs.map(valueText)).size > 1 ? `<p class="whint">Sources differ. Each is shown with its source.</p>\n` : "";
    return `<h2>${esc(def.label)}</h2>\n${differ}<ul class="loose">\n${li}\n</ul>`;
  }).filter(Boolean).join("\n");
  const id = pwId("E", e.id), url = `${SITE}/wiki/id/${id}`, at = e.published_at ?? now, pub = new Date(at);
  const pre = (label: string, s: string) => `<h3>${label}</h3><pre>${esc(s)}</pre><button type="button" class="copy">Copy</button>`;
  const apa = `Paite Wiki contributors. (${pub.getUTCFullYear()}, ${MONTHS[pub.getUTCMonth()]} ${pub.getUTCDate()}). ${e.name}. Paite Wiki. Retrieved ${longDate(now)}, from ${url}`;
  const chi = `Paite Wiki contributors. "${e.name}." Paite Wiki. Published ${longDate(at)}. Accessed ${longDate(now)}. ${url}.`;
  const bib = `@misc{paitewiki-e${id.slice(5)}, author = {{Paite Wiki contributors}}, title = {${bibEsc(e.name)}}, howpublished = {Paite Wiki}, year = {${pub.getUTCFullYear()}}, note = {${id}. Accessed ${new Date(now).toISOString().slice(0, 10)}}, url = {${url}}}`;
  const other = alts(e);
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/wiki/${PLURAL[t]}"><span aria-hidden="true">&larr;</span> ${TITLE[t]}</a></div><p class="kicker">Paite Wiki · ${t[0].toUpperCase() + t.slice(1)}</p><h1>${esc(e.name)}</h1></header>
<main class="gl wiki">
${other.length ? `<p>Also known as ${other.map(esc).join(", ")}</p>\n` : ""}${e.summary ? `<p>${esc(hideContacts(e.summary))}</p>\n` : ""}${sections || "<p>No facts have been added yet.</p>"}
<p class="note">Every fact shows its source. This page is available under <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener">CC BY 4.0</a>. <a href="/wiki/how">How the Paite Wiki works</a></p>
<details class="cite"><summary>Cite this page</summary>
<dl><dt>Permanent ID</dt><dd>${id}</dd><dt>Permanent link</dt><dd><a href="/wiki/id/${id}">${url}</a></dd><dt>Published</dt><dd>${longDate(at)}</dd></dl>
${pre("APA", apa)}
${pre("Chicago", chi)}
${pre("BibTeX", bib)}
</details>
<script>document.querySelectorAll(".cite .copy").forEach(function(x){if(!navigator.clipboard){x.remove();return}x.addEventListener("click",function(){navigator.clipboard.writeText(x.previousElementSibling.textContent);x.textContent="Copied"})})</script>
</main>`;
  return shell(`${e.name} · Paite Wiki`, `${e.name}: a ${t} in the Paite Wiki.`, `${SITE}/wiki/${t}/${e.slug}`, body);
}

export async function renderEntityList(env: Env, list: string): Promise<string | null> {
  const t = TYPES.find((x) => PLURAL[x] === list);
  if (!t) return null;
  const rows = await visible(env, t);
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/wiki"><span aria-hidden="true">&larr;</span> Paite Wiki</a></div><h1>${TITLE[t]}</h1><p>${TITLE[t]} in the Paite Wiki, each fact with its source.</p></header>
<main class="gl wiki">
${rows.length ? `<ul>\n${rows.map((r) => `<li><a href="/wiki/${t}/${esc(r.slug)}">${esc(r.name)}</a></li>`).join("\n")}\n</ul>` : `<p>${TITLE[t]} will appear here once reviewers publish them.</p>`}
</main>`;
  return shell(`${TITLE[t]} · Paite Wiki`, `${TITLE[t]} in the Paite Wiki.`, `${SITE}/wiki/${list}`, body);
}

// ---- Ask: published entities as site sources ----

/** One site item per visible entity: name, other names, summary and facts with their source titles. */
export async function entityItems(env: Env): Promise<{ siteKey: string; title: string; url: string; text: string }[]> {
  const rows = await visible(env);
  const facts = await factsOf(env, rows.map((r) => r.id), true);
  return rows.map((e) => {
    const text = [`Name: ${e.name}`, alts(e).length ? `Other names: ${alts(e).join(", ")}` : "", e.summary ? `Summary: ${e.summary}` : "",
      ...(facts.get(e.id) ?? []).map((f) => `${PROPS[e.type][f.prop]?.label ?? f.prop}: ${valueText(f)} (source: ${f.sourceTitle}${f.locator ? `, ${f.locator}` : ""})`)].filter(Boolean).join("\n");
    return { siteKey: `entity:${e.type}:${e.slug}`, title: `${e.name} (${e.type})`, url: `/wiki/${e.type}/${e.slug}`, text: text.length <= 4000 ? text : text.slice(0, Math.max(text.lastIndexOf("\n", 4000), 1)) };
  });
}
