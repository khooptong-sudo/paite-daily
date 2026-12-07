import { getContributors, wallNames } from "./contributors";
import { hasContacts } from "./privacy";
import type { Env } from "./types";

/**
 * Yearly and on-demand DOI snapshots of the open dataset (plans/036-doi-snapshots.md).
 * HARD RULE: this file never publishes a GitHub release. Publishing a release sends it to Zenodo for good, so the
 * only release calls here are create and update with `draft: true`. The owner reads the draft and presses Publish on GitHub.
 */

export const ZENODO_CONCEPT = "23349155";
const ALLOWED_TOP = new Set([
  ".github", "audio", "bible", "books", "community", "daily", "dictionary", "docs", "eval", "huggingface", "oral", "prompts", "proverbs", "scripts", "training", "wiki", "words",
  ".gitignore", ".nojekyll", ".zenodo.json", "CITATION.cff", "CONTRIBUTING.md", "CONTRIBUTORS.md", "LICENSE", "README.md", "corrections.json", "glossary.json", "grammar_notes.md", "paite_phrasebook.json",
  "MANIFEST.sha256", "stats.json",
]);
const SCAN = /^(?:(?:community|proverbs|wiki|oral|words|books)\/.*\.jsonl?|audio\/recordings\.jsonl|corrections\.json|glossary\.json)$/;
// Exported item ids that carry a consent id: prefix -> consents.kind. community:<n> is a sentence id, wiki:<n> a source id and
// link:<n> a word pair, so none of those can be matched to a consent row.
const CONSENT_KIND: Record<string, string> = { audio: "recording", oral: "oral_recording", book: "book", proverb: "proverb" };
const MAX_NEW_HASHES = 700; // Worker subrequest budget; the rest is hashed on the next run
const MAX_PROBLEMS = 200;

export type Problem = { file: string; line?: number; kind: string; detail: string };
export type Counts = { sentences: number; cc0: number; ccby: number; recordings: number; oral: number; words: number; dictionary: number; entities: number; facts: number; parallel: number; monolingual: number };
export type CheckResult = { ok: boolean; problems: Problem[]; files: number; bytes: number };
type FileHash = { path: string; sha256: string; size: number };
type Scan = CheckResult & { head: string; entries: { path: string; sha: string; size: number }[]; hashes: FileHash[]; counts: Counts; meta: Map<string, string> };

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (b: BufferSource) => hex(await crypto.subtle.digest("SHA-256", b));
// The id git gives a file: sha1("blob <size>\0" + bytes).
async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const head = enc.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  return hex(await crypto.subtle.digest("SHA-1", all));
}
const headers = (env: Env, raw = false) => ({ authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "user-agent": "paite-daily", "content-type": "application/json" });
const api = (env: Env, p: string) => `https://api.github.com/repos/${env.CORPUS_REPO}${p}`;
export async function ghJson<T>(env: Env, fetcher: typeof fetch, p: string, init: RequestInit = {}): Promise<T> {
  const res = await fetcher(api(env, p), { ...init, headers: headers(env), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${p} ${res.status}`);
  return (await res.json()) as T;
}
async function blobBytes(env: Env, fetcher: typeof fetch, sha: string): Promise<Uint8Array> {
  const res = await fetcher(api(env, `/git/blobs/${sha}`), { headers: headers(env, true), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GitHub GET blob ${sha} ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
const newlines = (b: Uint8Array) => { let n = 0; for (const x of b) if (x === 10) n++; return n; };

/** Path inside a parsed JSON value of the first string a visitor could read a phone number or email in. */
function contactIn(v: unknown, path = ""): string | null {
  if (typeof v === "string") return hasContacts(v) ? path || "(text)" : null;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const r = contactIn(v[i], `${path}[${i}]`); if (r) return r; } return null; }
  if (v && typeof v === "object") { for (const [k, x] of Object.entries(v)) { const r = contactIn(x, path ? `${path}.${k}` : k); if (r) return r; } }
  return null;
}
function withdrawnKey(id: string): string | null {
  const m = /^(audio|oral|book|proverb):(\d+)/.exec(id);
  return m ? `${CONSENT_KIND[m[1]]}:${m[2]}` : null;
}

async function scan(env: Env, fetcher: typeof fetch): Promise<Scan> {
  const ref = await ghJson<{ object: { sha: string } }>(env, fetcher, `/git/ref/heads/${encodeURIComponent(env.CORPUS_BRANCH)}`);
  const head = ref.object.sha;
  const commit = await ghJson<{ tree: { sha: string } }>(env, fetcher, `/git/commits/${head}`);
  const tree = await ghJson<{ truncated?: boolean; tree: { path: string; type: string; sha: string; size?: number }[] }>(env, fetcher, `/git/trees/${commit.tree.sha}?recursive=1`);
  const entries = tree.tree.filter((e) => e.type === "blob").map((e) => ({ path: e.path, sha: e.sha, size: e.size ?? 0 }));
  const problems: Problem[] = [];
  const add = (p: Problem) => { if (problems.length < MAX_PROBLEMS) problems.push(p); };
  if (tree.truncated) add({ file: "(tree)", kind: "truncated", detail: "GitHub cut the file list short, so the snapshot cannot be checked." });
  for (const e of entries) if (!ALLOWED_TOP.has(e.path.split("/")[0])) add({ file: e.path, kind: "stray", detail: "This path is outside the folders a snapshot may contain." });

  const withdrawn = new Set((await env.DB.prepare("SELECT kind, item_id FROM consents WHERE withdrawn_at IS NOT NULL").all<{ kind: string; item_id: string }>()).results.map((r) => `${r.kind}:${r.item_id}`));
  for (const e of entries) {
    const m = /^audio\/(\d+)\.[a-z0-9]+$/.exec(e.path);
    if (m && withdrawn.has(`recording:${m[1]}`)) add({ file: e.path, kind: "withdrawn", detail: `Recording ${m[1]} had its consent withdrawn.` });
  }
  const cached = new Map((await env.DB.prepare("SELECT blob_sha, sha256 FROM snapshot_hashes").all<{ blob_sha: string; sha256: string }>()).results.map((r) => [r.blob_sha, r.sha256]));

  const counts: Counts = { sentences: 0, cc0: 0, ccby: 0, recordings: 0, oral: 0, words: 0, dictionary: 0, entities: 0, facts: 0, parallel: 0, monolingual: 0 };
  const meta = new Map<string, string>();
  const hashes: FileHash[] = [];
  const fresh: [string, string][] = [];
  let budget = MAX_NEW_HASHES, skipped = 0;
  const wantsBytes = (p: string) => SCAN.test(p) || p === ".zenodo.json" || p === "CITATION.cff" || p === "dictionary/paite-english-dictionary.json" || /^training\/(parallel|monolingual)\.jsonl$/.test(p);

  async function one(e: { path: string; sha: string; size: number }) {
    let sha256 = cached.get(e.sha);
    let bytes: Uint8Array | null = null;
    if (wantsBytes(e.path) || !sha256) {
      if (!sha256 && !wantsBytes(e.path) && budget-- <= 0) { skipped++; return; }
      bytes = await blobBytes(env, fetcher, e.sha);
      if (!sha256) { sha256 = await sha256Hex(bytes); fresh.push([e.sha, sha256]); }
    }
    hashes.push({ path: e.path, sha256, size: e.size });
    if (!bytes) return;
    const text = () => new TextDecoder().decode(bytes!);
    if (e.path === ".zenodo.json" || e.path === "CITATION.cff") meta.set(e.path, text());
    else if (e.path === "training/parallel.jsonl") counts.parallel = newlines(bytes);
    else if (e.path === "training/monolingual.jsonl") counts.monolingual = newlines(bytes);
    else if (e.path === "dictionary/paite-english-dictionary.json") counts.dictionary = (JSON.parse(text()).dictionary ?? []).length;
    else if (SCAN.test(e.path)) {
      if (e.path.endsWith(".jsonl")) {
        const lines = text().split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].trim()) continue;
          let row: Record<string, unknown>;
          try { row = JSON.parse(lines[i]); } catch { add({ file: e.path, line: i + 1, kind: "unreadable", detail: "This line is not valid JSON." }); continue; }
          const where = contactIn(row);
          if (where) add({ file: e.path, line: i + 1, kind: "contact", detail: `A phone number or email is not hidden (${where}).` });
          const key = typeof row.id === "string" ? withdrawnKey(row.id) : null;
          if (key && withdrawn.has(key)) add({ file: e.path, line: i + 1, kind: "withdrawn", detail: `${row.id} had its consent withdrawn.` });
          if (e.path.startsWith("community/")) { counts.sentences++; if (row.licence === "CC0-1.0") counts.cc0++; else counts.ccby++; }
          else if (e.path === "audio/recordings.jsonl") counts.recordings++;
          else if (e.path === "oral/recordings.jsonl") counts.oral++;
          else if (e.path === "wiki/entities.jsonl") { counts.entities++; counts.facts += Array.isArray(row.facts) ? row.facts.length : 0; }
        }
      } else {
        let doc: unknown;
        try { doc = JSON.parse(text()); } catch { add({ file: e.path, kind: "unreadable", detail: "This file is not valid JSON." }); return; }
        const where = contactIn(doc);
        if (where) add({ file: e.path, kind: "contact", detail: `A phone number or email is not hidden (${where}).` });
        if (e.path === "glossary.json") counts.words = ((doc as { entries?: unknown[] }).entries ?? []).length;
      }
    }
  }
  const queue = [...entries];
  await Promise.all(Array.from({ length: 5 }, async () => { for (let e = queue.shift(); e; e = queue.shift()) await one(e); }));
  for (let i = 0; i < fresh.length; i += 50) {
    await env.DB.batch(fresh.slice(i, i + 50).map(([b, s]) => env.DB.prepare("INSERT OR IGNORE INTO snapshot_hashes (blob_sha, sha256) VALUES (?1, ?2)").bind(b, s)));
  }
  if (skipped) add({ file: "(hashing)", kind: "incomplete", detail: `${skipped} files are not hashed yet. Run it again; the hashes already done are kept.` });
  problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  return { ok: problems.length === 0, problems, files: entries.length, bytes: entries.reduce((n, e) => n + e.size, 0), head, entries, hashes, counts, meta };
}

/** Reads the dataset at the branch head and lists everything that would stop a snapshot. */
export async function checkDataset(env: Env, fetcher: typeof fetch): Promise<CheckResult> {
  const { ok, problems, files, bytes } = await scan(env, fetcher);
  return { ok, problems, files, bytes };
}

/** MANIFEST.sha256: "sha256  path", sorted by path, one line per file. */
export function buildManifest(files: { path: string; sha256: string }[]): string {
  return [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => `${f.sha256}  ${f.path}`).join("\n") + "\n";
}

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const parse = (t: string) => { const m = SEMVER.exec(t); return m ? [+m[1], +m[2], +m[3]] : null; };
/** Next version from the published tags. A tag that already exists (published, or a git tag) is never reused. */
export function nextVersion(kind: "yearly" | "minor", published: string[], taken: string[] = published): string {
  const v = published.map(parse).filter((x): x is number[] => !!x).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).pop() ?? [1, 0, 0];
  let [major, minor] = kind === "yearly" ? [v[0] + 1, 0] : [v[0], v[1] + 1];
  while (taken.includes(`v${major}.${minor}.0`)) minor++;
  return `${major}.${minor}.0`;
}

const n = (x: number) => x.toLocaleString("en-US");
const LABELS: [keyof Counts, string][] = [["sentences", "sentence pairs"], ["recordings", "voice recordings"], ["oral", "oral histories"], ["words", "word-list entries"], ["dictionary", "dictionary entries"], ["entities", "wiki entities"], ["facts", "wiki facts"], ["parallel", "parallel training rows"], ["monolingual", "monolingual training rows"]];

export function releaseNotes(version: string, counts: Counts, prev: { tag: string; counts: Counts | null } | null, manifestSha: string): string {
  const out = [`Paite Open Language Data, version ${version}.`, "", "What is in it:"];
  out.push(`- ${n(counts.sentences)} Paite–English sentence pairs written by speakers on Paite Daily, each checked by a second speaker (${n(counts.cc0)} CC0 1.0, ${n(counts.ccby)} CC BY 4.0, marked on each line)`);
  out.push(`- ${n(counts.recordings)} voice recordings of speakers reading checked lines aloud (CC BY 4.0)`);
  if (counts.oral) out.push(`- ${n(counts.oral)} oral histories, open-dataset recordings only (CC BY 4.0)`);
  out.push(`- ${n(counts.words)} reviewed word-list entries`);
  out.push("- The Laisiangthou Paite Bible (John Samte, used with permission), aligned verse by verse with the public-domain World English Bible");
  out.push(`- An English–Paite dictionary of ${n(counts.dictionary)} entries from the "Paite English Dictionary" Android app, used with its author's permission (please credit the app)`);
  if (counts.entities) out.push(`- ${n(counts.entities)} Paite Wiki entities with ${n(counts.facts)} sourced facts`);
  out.push(`- Ready-to-train JSONL files: ${n(counts.parallel)} parallel and ${n(counts.monolingual)} monolingual rows, with fixed train/dev/test splits`);
  if (prev) {
    out.push("", `What changed since ${prev.tag.replace(/^v/, "")}:`);
    const p = prev.counts;
    const lines = p ? LABELS.filter(([k]) => counts[k] !== p[k]).map(([k, l]) => `- ${l[0].toUpperCase() + l.slice(1)}: ${n(p[k])} to ${n(counts[k])} (${counts[k] > p[k] ? "+" : "-"}${n(Math.abs(counts[k] - p[k]))})`) : [];
    out.push(...(lines.length ? lines : [p ? "- No change in the counts above." : `- The counts for ${prev.tag.replace(/^v/, "")} were not recorded, so no comparison is shown.`]));
  }
  out.push("", `MANIFEST.sha256 lists the SHA-256 of every file. The manifest's own SHA-256 is ${manifestSha}.`, "", "Rights holders can open an issue in this repository.");
  return out.join("\n");
}

/** Bump version and date in .zenodo.json and CITATION.cff, keeping each file's layout; add named contributors to .zenodo.json. */
export function updateMetadata(zenodo: string, cff: string, version: string, date: string, names: string[] = []): { zenodo: string; cff: string } {
  let z = zenodo;
  const set = (key: string, val: string) => {
    const re = new RegExp(`("${key}":\\s*)"[^"]*"`);
    z = re.test(z) ? z.replace(re, `$1${JSON.stringify(val)}`) : z.replace(/("title":\s*"[^"]*",\n)/, `$1  "${key}": ${JSON.stringify(val)},\n`);
  };
  set("version", version); set("publication_date", date);
  const fresh = names.filter((x) => x && !z.includes(JSON.stringify(x)));
  if (fresh.length) z = z.replace(/("contributors":\s*\[\n)([\s\S]*?)(\n\s*\])/, (_m, a: string, body: string, c: string) => `${a}${body},\n${fresh.map((x) => `    {"name": ${JSON.stringify(x)}, "type": "DataCollector"}`).join(",\n")}${c}`);
  const c = cff.replace(/^version: .*$/m, `version: ${version}`).replace(/^date-released: .*$/m, `date-released: ${date}`);
  return { zenodo: z, cff: c };
}

type Release = { id: number; tag_name: string; draft: boolean; html_url: string; published_at: string | null; name?: string };
export async function listReleases(env: Env, fetcher: typeof fetch): Promise<Release[]> {
  return ghJson<Release[]>(env, fetcher, "/releases?per_page=100");
}
const published = (rs: Release[]) => rs.filter((r) => !r.draft);

export type SnapshotResult = { ok: boolean; problems: Problem[]; version?: string; tag?: string; commit?: string; draftUrl?: string; updated?: boolean };

export async function prepareSnapshot(env: Env, fetcher: typeof fetch, kind: "yearly" | "minor", now: number): Promise<SnapshotResult> {
  const s = await scan(env, fetcher);
  if (!s.ok) return { ok: false, problems: s.problems };
  const releases = await listReleases(env, fetcher);
  const tags = (await ghJson<{ name: string }[]>(env, fetcher, "/tags?per_page=100")).map((t) => t.name);
  const pub = published(releases).map((r) => r.tag_name);
  const version = nextVersion(kind, pub, [...pub, ...tags]);
  const tag = `v${version}`;
  const date = new Date(now).toISOString().slice(0, 10);
  const prevTag = pub.filter((t) => parse(t)).sort((a, b) => { const x = parse(a)!, y = parse(b)!; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }).pop() ?? null;

  let prevCounts: Counts | null = null;
  if (prevTag) {
    const r = await fetcher(api(env, `/contents/stats.json?ref=${encodeURIComponent(prevTag)}`), { headers: headers(env, true), signal: AbortSignal.timeout(15_000) });
    if (r.ok) { try { prevCounts = (JSON.parse(await r.text()) as { counts?: Counts }).counts ?? null; } catch { /* no usable stats */ } }
  }

  const zen = s.meta.get(".zenodo.json"), cff = s.meta.get("CITATION.cff");
  if (!zen || !cff) return { ok: false, problems: [{ file: ".zenodo.json / CITATION.cff", kind: "missing", detail: "Both metadata files must exist before a snapshot." }] };
  const names = (wallNames(await getContributors(env))).filter((x) => x.trim() && !hasContacts(x));
  const meta = updateMetadata(zen, cff, version, date, names);
  const stats = JSON.stringify({ version, date, counts: s.counts }, null, 2) + "\n";
  const next = new Map([[".zenodo.json", meta.zenodo], ["CITATION.cff", meta.cff], ["stats.json", stats]]);
  const all = s.hashes.filter((h) => h.path !== "MANIFEST.sha256" && !next.has(h.path));
  const sizes = new Map<string, number>();
  for (const [p, t] of next) { const b = enc.encode(t); sizes.set(p, b.length); all.push({ path: p, sha256: await sha256Hex(b), size: b.length }); }
  const manifest = buildManifest(all);
  next.set("MANIFEST.sha256", manifest);
  const body = releaseNotes(version, s.counts, prevTag ? { tag: prevTag, counts: prevCounts } : null, await sha256Hex(enc.encode(manifest)));

  // one commit with the four changed files; skipped when the head already holds exactly these files
  const have = new Map(s.entries.map((e) => [e.path, e.sha]));
  const changed: [string, string][] = [];
  for (const [p, t] of next) if (have.get(p) !== (await gitBlobSha(enc.encode(t)))) changed.push([p, t]);
  let commit = s.head;
  if (changed.length) {
    const baseTree = (await ghJson<{ tree: { sha: string } }>(env, fetcher, `/git/commits/${s.head}`)).tree.sha;
    const items = [];
    for (const [p, t] of changed) {
      const blob = await ghJson<{ sha: string }>(env, fetcher, "/git/blobs", { method: "POST", body: JSON.stringify({ content: t, encoding: "utf-8" }) });
      items.push({ path: p, mode: "100644", type: "blob", sha: blob.sha });
    }
    const t = await ghJson<{ sha: string }>(env, fetcher, "/git/trees", { method: "POST", body: JSON.stringify({ base_tree: baseTree, tree: items }) });
    const c = await ghJson<{ sha: string }>(env, fetcher, "/git/commits", { method: "POST", body: JSON.stringify({ message: `snapshot: version ${version} (manifest, stats, metadata)`, tree: t.sha, parents: [s.head] }) });
    await ghJson(env, fetcher, `/git/refs/heads/${encodeURIComponent(env.CORPUS_BRANCH)}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha }) });
    commit = c.sha;
  }

  // Draft only. Never `draft: false`: publishing is the owner's button on GitHub.
  const existing = releases.find((r) => r.draft && r.tag_name === tag);
  const payload = { tag_name: tag, target_commitish: commit, name: `Paite Open Language Data ${version}`, body, draft: true };
  const rel = existing
    ? await ghJson<Release>(env, fetcher, `/releases/${existing.id}`, { method: "PATCH", body: JSON.stringify(payload) })
    : await ghJson<Release>(env, fetcher, "/releases", { method: "POST", body: JSON.stringify(payload) });
  return { ok: true, problems: [], version, tag, commit, draftUrl: rel.html_url, updated: !!existing };
}

/** What /admin shows: the latest published release and any open draft. */
export async function snapshotState(env: Env, fetcher: typeof fetch): Promise<{ latest: { tag: string; date: string | null; url: string } | null; draft: { tag: string; url: string } | null }> {
  const rs = await listReleases(env, fetcher);
  const latest = published(rs).filter((r) => parse(r.tag_name)).sort((a, b) => { const x = parse(a.tag_name)!, y = parse(b.tag_name)!; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; })[0];
  const draft = rs.find((r) => r.draft);
  return { latest: latest ? { tag: latest.tag_name, date: latest.published_at, url: latest.html_url } : null, draft: draft ? { tag: draft.tag_name, url: draft.html_url } : null };
}

// ---- Zenodo: the newest version and its DOI, cached for a day ----
const ZENODO_KEY = "https://paite.lamkalabs.com/_cache/zenodo-latest";
export type ZenodoLatest = { version: string; doi: string };
export async function clearZenodoCache(): Promise<void> { try { await caches.default.delete(new Request(ZENODO_KEY)); } catch { /* no cache */ } }
export async function zenodoLatest(fetcher: typeof fetch): Promise<ZenodoLatest | null> {
  const key = new Request(ZENODO_KEY);
  try { const hit = await caches.default.match(key); if (hit) return (await hit.json()) as ZenodoLatest; } catch { /* no cache */ }
  try {
    const get = async (url: string) => { const r = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error(String(r.status)); return (await r.json()) as { doi?: string; metadata?: { version?: string }; links?: { latest?: string; self?: string } }; };
    let r = await get(`https://zenodo.org/api/records/${ZENODO_CONCEPT}`);
    if (r.links?.latest && r.links.latest !== r.links.self && /^https:\/\/zenodo\.org\//.test(r.links.latest)) r = await get(r.links.latest);
    const version = r.metadata?.version, doi = r.doi;
    if (typeof version !== "string" || typeof doi !== "string" || !/^10\.\d+\/\S+$/.test(doi) || !/^[\w.+-]{1,30}$/.test(version)) return null;
    const out = { version, doi };
    try { await caches.default.put(key, new Response(JSON.stringify(out), { headers: { "cache-control": "max-age=86400" } })); } catch { /* no cache */ }
    return out;
  } catch { return null; }
}
