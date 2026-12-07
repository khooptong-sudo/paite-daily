import { TERMS } from "./consent";
import { toBase64Utf8 } from "./export";
import { marksOf, partsOf, streamPart, titleOf } from "./oral";
import { hideContacts } from "./privacy";
import { ghJson, listReleases, ZENODO_CONCEPT } from "./snapshot";
import type { Env } from "./types";

// Archive deposits (plans/037-archive-deposits.md). Nothing public leaves without the owner pressing a button, except the
// anonymous Software Heritage "save" request, which only asks them to copy repos that are already public.

const DAY = 86_400_000;
export const CODE_REPO = "https://github.com/khooptong-sudo/paite-daily";
const SWH = "https://archive.softwareheritage.org/api/1/origin/save/git/url/";
export const WORKFLOW_PATH = ".github/workflows/internet-archive.yml";

// ---------------------------------------------------------------------------------------------------- Internet Archive

/** Runs in the dataset repo on every published release. Skips, with one log line, when the two secrets are missing. */
export const IA_WORKFLOW = [
  "# Copies each published release to the Internet Archive. Needs the repo secrets IA_ACCESS_KEY and IA_SECRET_KEY.",
  "name: Internet Archive copy",
  "on:",
  "  release:",
  "    types: [published]",
  "jobs:",
  "  upload:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "        with:",
  "          ref: ${{ github.event.release.tag_name }}",
  "      - name: Upload to the Internet Archive",
  "        env:",
  "          IA_ACCESS_KEY: ${{ secrets.IA_ACCESS_KEY }}",
  "          IA_SECRET_KEY: ${{ secrets.IA_SECRET_KEY }}",
  "          TAG: ${{ github.event.release.tag_name }}",
  "        run: |",
  '          if [ -z "$IA_ACCESS_KEY" ] || [ -z "$IA_SECRET_KEY" ]; then',
  '            echo "IA_ACCESS_KEY or IA_SECRET_KEY is not set: skipping the Internet Archive copy."',
  "            exit 0",
  "          fi",
  '          VERSION="${TAG#v}"',
  '          ID="paite-open-language-data-v${VERSION}"',
  '          ZIP="${ID}.zip"',
  '          git archive --format=zip -o "$ZIP" HEAD',
  "          pip install internetarchive",
  "          mkdir -p ~/.config/internetarchive",
  '          printf "[s3]\\naccess = %s\\nsecret = %s\\n" "$IA_ACCESS_KEY" "$IA_SECRET_KEY" > ~/.config/internetarchive/ia.ini',
  '          ia upload "$ID" "$ZIP" MANIFEST.sha256 \\',
  '            --metadata="title:Paite Open Language Data ${VERSION}" \\',
  '            --metadata="creator:Paite Daily contributors" \\',
  '            --metadata="date:$(date -u +%Y-%m-%d)" \\',
  '            --metadata="licenseurl:https://creativecommons.org/licenses/by/4.0/" \\',
  `            --metadata="description:Open Paite-English language data, version \${VERSION}. Sentence pairs are CC0 1.0 or CC BY 4.0, marked on each line. Zenodo DOI (all versions): https://doi.org/10.5281/zenodo.${ZENODO_CONCEPT}" \\`,
  '            --metadata="collection:opensource_media" \\',
  '            --metadata="mediatype:data" \\',
  '            --metadata="subject:Paite;Tibeto-Burman;language data"',
].join("\n") + "\n";

/** Tries to commit the workflow to the dataset repo. A token without the `workflow` scope is refused: the page then shows the YAML to add by hand. */
export async function installIaWorkflow(env: Env, fetcher: typeof fetch): Promise<{ ok: true } | { ok: false; yaml: string; url: string }> {
  try {
    let sha: string | undefined;
    try { sha = (await ghJson<{ sha: string }>(env, fetcher, `/contents/${WORKFLOW_PATH}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`)).sha; } catch (e) { if (!/ 404$/.test(String(e))) throw e; }
    await ghJson(env, fetcher, `/contents/${WORKFLOW_PATH}`, { method: "PUT", body: JSON.stringify({ message: "Add Internet Archive copy workflow", content: toBase64Utf8(IA_WORKFLOW), branch: env.CORPUS_BRANCH, sha }) });
    return { ok: true };
  } catch {
    return { ok: false, yaml: IA_WORKFLOW, url: `https://github.com/${env.CORPUS_REPO}/new/${env.CORPUS_BRANCH}?filename=${WORKFLOW_PATH}` };
  }
}

/** The Internet Archive item for a release tag, or null when the archive does not know it (yet) or cannot be reached. */
export async function iaItem(fetcher: typeof fetch, tag: string): Promise<{ id: string; url: string } | null> {
  const id = `paite-open-language-data-v${tag.replace(/^v/, "")}`;
  try {
    const r = await fetcher(`https://archive.org/metadata/${id}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (!r.ok || !(await r.json() as { metadata?: unknown }).metadata) return null;
    return { id, url: `https://archive.org/details/${id}` };
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------- Software Heritage

type Save = { id?: number; save_request_status?: string; save_task_status?: string; visit_date?: string | null };
const swhStatus = (j: Save) => j.save_task_status && j.save_task_status !== "not created" ? j.save_task_status : (j.save_request_status ?? "pending");

/** Asks Software Heritage to archive a public repo. No account needed. Records the request. */
export async function requestSwhSave(env: Env, fetcher: typeof fetch, repoUrl: string, now: number, tag: string | null = null): Promise<{ id: number | null; status: string }> {
  const res = await fetcher(`${SWH}${repoUrl}/`, { method: "POST", headers: { accept: "application/json", "user-agent": "paite-daily" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`SWH save ${repoUrl} ${res.status}`);
  const j = (await res.json()) as Save;
  const status = swhStatus(j);
  await env.DB.prepare("INSERT INTO archive_deposits (archive, item, ref, status, detail, created_at, updated_at) VALUES ('swh', ?1, ?2, ?3, ?4, ?5, ?5)")
    .bind(repoUrl, j.id == null ? null : String(j.id), status, JSON.stringify({ tag, visit_date: j.visit_date ?? null }), now).run();
  return { id: j.id ?? null, status };
}

type Dep = { id: number; ref: string | null; status: string | null; detail: string | null; created_at: number };
const lastSwh = (env: Env, repo: string) => env.DB.prepare("SELECT id, ref, status, detail, created_at FROM archive_deposits WHERE archive = 'swh' AND item = ?1 ORDER BY id DESC LIMIT 1").bind(repo).first<Dep>();

/**
 * Nightly. Asks Software Heritage to archive the dataset repo after a new published release or after 30 days, and the code repo
 * every 30 days; never more than one request a repo a day. Returns null when nothing was asked. Throws after trying every repo if any step failed.
 */
export async function runSwh(env: Env, fetcher: typeof fetch, now: number): Promise<{ requested: string[] } | null> {
  const repos = [`https://github.com/${env.CORPUS_REPO}`, CODE_REPO];
  const requested: string[] = [], errors: string[] = [];
  for (const repo of repos) {
    try {
      let last = await lastSwh(env, repo);
      if (last && last.status !== "succeeded" && last.status !== "failed" && last.ref) { // look up how the last request went
        const res = await fetcher(`${SWH}${repo}/`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
        if (res.ok) {
          const mine = ((await res.json()) as Save[]).find((x) => String(x.id) === last!.ref);
          if (mine) {
            const d = { ...JSON.parse(last.detail ?? "{}"), visit_date: mine.visit_date ?? null };
            await env.DB.prepare("UPDATE archive_deposits SET status = ?2, detail = ?3, updated_at = ?4 WHERE id = ?1").bind(last.id, swhStatus(mine), JSON.stringify(d), now).run();
            last = await lastSwh(env, repo);
          }
        }
      }
      if (last && now - last.created_at < DAY) continue;
      const tag = repo === repos[0] ? (await listReleases(env, fetcher)).filter((r) => !r.draft && /^v\d+\.\d+\.\d+$/.test(r.tag_name)).map((r) => r.tag_name).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).pop() ?? null : null;
      const seen = last ? (JSON.parse(last.detail ?? "{}") as { tag?: string | null }).tag ?? null : null;
      if (last && now - last.created_at < 30 * DAY && !(tag && tag !== seen)) continue;
      await requestSwhSave(env, fetcher, repo, now, tag ?? seen);
      requested.push(repo);
    } catch (e) { errors.push(String(e)); }
  }
  if (errors.length) throw new Error(errors.join("; "));
  return requested.length ? { requested } : null;
}

// ---------------------------------------------------------------------------------------------------- zip (store only)

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b: Uint8Array): number { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** A zip with every file stored as it is (no compression). Fine for CSV and text. */
export function zipStore(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(10, 0, true); local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, n.length, true);
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true); head.setUint16(4, 20, true); head.setUint16(6, 20, true); head.setUint16(8, 0x0800, true); head.setUint16(14, 0x21, true);
    head.setUint32(16, crc, true); head.setUint32(20, data.length, true); head.setUint32(24, data.length, true); head.setUint16(28, n.length, true); head.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    central.push(new Uint8Array(head.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------------- oral audio for PARADISEC

type Rec = Parameters<typeof titleOf>[0];
type Seg = { recording_id: number; n: number; r2_key: string; bytes: number; sha256: string };
const OPEN_ACCESS = "Open (CC-BY-4.0)", CLOSED_ACCESS = "Closed: archive only, not for public playback";
// Accepted, and the speaker's agreement carries the words that cover an outside archive. Binds ?1 = open words, ?2 = archive words.
// Older agreements (the old words) never match: those speakers must be asked again.
const ELIGIBLE = `r.status = 'accepted' AND EXISTS (SELECT 1 FROM consents c WHERE c.kind = 'oral_recording' AND c.item_id = CAST(r.id AS TEXT) AND c.withdrawn_at IS NULL
  AND c.terms = CASE r.consent_choice WHEN 'open' THEN ?1 WHEN 'archive' THEN ?2 END)`;
const NOT_DEPOSITED = "AND NOT EXISTS (SELECT 1 FROM oral_deposits d WHERE d.recording_id = r.id AND d.archive = 'paradisec')";

export const DEFAULT_COLLECTION = "XX1";
export const isCollectionId = (s: string) => /^[A-Z][A-Z0-9]{1,9}$/.test(s);
export const itemId = (r: Pick<Rec, "id">) => `PAITE${String(r.id).padStart(4, "0")}`;
const ext = (key: string) => key.split(".").pop() ?? "bin";
const fileName = (collection: string, r: Pick<Rec, "id">, s: Pick<Seg, "n" | "r2_key">) => `${collection}-${itemId(r)}-${s.n}.${ext(s.r2_key).toLowerCase()}`;

async function eligible(env: Env, deposited: boolean): Promise<{ recs: Rec[]; segs: Map<number, Seg[]> }> {
  const { results: recs } = await env.DB.prepare(`SELECT r.* FROM oral_recordings r WHERE ${ELIGIBLE} ${deposited ? "" : NOT_DEPOSITED} ORDER BY r.id`).bind(TERMS.oralOpen, TERMS.oralArchive).all<Rec>();
  const segs = new Map<number, Seg[]>();
  if (recs.length) {
    const { results } = await env.DB.prepare("SELECT recording_id, n, r2_key, bytes, sha256 FROM oral_segments ORDER BY recording_id, n").all<Seg>();
    const want = new Set(recs.map((r) => r.id));
    for (const s of results) if (want.has(s.recording_id)) segs.set(s.recording_id, [...(segs.get(s.recording_id) ?? []), s]);
  }
  return { recs, segs };
}

// PARADISEC item sheet, template v3 (2025-06-12): 14 fixed columns, then six Role / First name / Last name groups.
const COLUMNS = ["Item Identifier", "Item Title", "Item Description", "Content Language", "Subject Language", "Country/Countries", "Origination Date", "Region", "Original media", "Data Categories", "Data Type", "Discourse Type", "Dialect", "Language as given", ...Array.from({ length: 6 }, () => ["Role", "First name", "Last name"]).flat()];
const cell = (v: string) => {
  const t = /^[=+\-@]/.test(v) ? "'" + v : v; // a spreadsheet must not run typed text as a formula
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const LANG: Record<string, string> = { pck: "pck", en: "eng", mixed: "pck|eng" };
const LANG_NAME: Record<string, string> = { pck: "Paite", en: "English", mixed: "Paite|English" };

/** The package for the language archive: the eligible recordings not yet deposited. No contact details, birth years or audio bytes. */
export async function oralPackage(env: Env, collection = DEFAULT_COLLECTION): Promise<{ count: number; files: Record<string, string> }> {
  const { recs, segs } = await eligible(env, false);
  const rows: string[] = [], list: string[] = [], access: string[] = [], files: Record<string, string> = {};
  for (const r of recs) {
    const item = itemId(r), mine = segs.get(r.id) ?? [];
    const where = r.village ?? r.place;
    const interviewer = hideContacts(r.interviewer ?? "") || "Unknown";
    rows.push([
      item, titleOf(r), `${r.summary ?? ""}${where ? ` Recorded in ${where}.` : ""}`.trim(), LANG[r.language] ?? r.language, "pck", "IN",
      new Date(r.recorded_at).toISOString().slice(0, 10), "", "Digital audio", "primary text", "Sound", "narrative", "", LANG_NAME[r.language] ?? "",
      "speaker", r.show_name && r.speaker_name ? r.speaker_name : "Anonymous", "", "interviewer", interviewer, "",
      ...Array(12).fill(""),
    ].map((v) => cell(hideContacts(v))).join(","));
    access.push(`${item}  ${r.consent_choice === "open" ? OPEN_ACCESS : CLOSED_ACCESS}`);
    for (const s of mine) list.push(`${s.sha256}  ${s.bytes}  ${fileName(collection, r, s)}`);
    const parts = partsOf(r);
    if (parts.length) {
      const marks = marksOf(r).filter((m) => m.label);
      files[`transcripts/${collection}-${item}-transcript.txt`] = hideContacts(`${titleOf(r)}\n\n${parts.map((p) => `[part ${p.n}] ${p.text}`).join("\n\n")}\n${marks.length ? `\nTime marks:\n${marks.map((m) => `${Math.floor(m.ms / 60000)}:${String(Math.floor(m.ms / 1000) % 60).padStart(2, "0")} ${m.label}`).join("\n")}\n` : ""}`);
    }
  }
  const collectionTxt = [
    `Collection ID: ${collection}`, "Collection Title: Paite oral histories (Paite Daily)",
    "Collection Description: Oral histories in Paite recorded with elders through Paite Daily (paite.lamkalabs.com), each with the speaker's recorded agreement.",
    "Collector first name: (fill in)", "Collector last name: (fill in)", "",
    "Access per item (set this in the PARADISEC catalog; the spreadsheet has no access column):", ...access, "",
    ...(collection === DEFAULT_COLLECTION ? ["XX1 is a stand-in. Put the collection ID PARADISEC gives you in the Admin box and download the package again."] : []),
    "Audio is in the format the phone recorded (webm/ogg/mp4). PARADISEC keeps WAV and MP3, so ask them whether they convert it or you should.", "",
  ].join("\n");
  return { count: recs.length, files: { "metadata.csv": [COLUMNS.join(","), ...rows].join("\r\n") + "\r\n", "collection.txt": collectionTxt, ...files, "files.txt": "sha256  bytes  file\n" + list.join("\n") + (list.length ? "\n" : "") } };
}

/** One audio part for the owner, only when its recording could go to the archive. Null otherwise. */
export async function archiveAudio(req: Request, env: Env, key: string, collection = DEFAULT_COLLECTION): Promise<Response | null> {
  const { recs, segs } = await eligible(env, true);
  for (const r of recs) {
    const s = (segs.get(r.id) ?? []).find((x) => x.r2_key === key);
    if (!s) continue;
    const res = await streamPart(req, env, key, "private, no-store");
    res.headers.set("content-disposition", `attachment; filename="${fileName(collection, r, s)}"`);
    return res;
  }
  return null;
}

/** The owner has uploaded this recording to the language archive under `item`. False when it is no longer eligible or already marked. */
export async function markDeposited(env: Env, id: number, item: string, now: number): Promise<boolean> {
  const { recs } = await eligible(env, false);
  if (!recs.some((r) => r.id === id)) return false;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO oral_deposits (recording_id, archive, deposited_at, archive_item) VALUES (?1, 'paradisec', ?2, ?3)").bind(id, now, item),
    env.DB.prepare("INSERT INTO archive_deposits (archive, item, ref, status, detail, created_at, updated_at) VALUES ('paradisec', ?1, ?2, 'deposited', NULL, ?3, ?3)").bind(item, String(id), now),
  ]);
  return true;
}

/** The owner has told the archive to remove it. */
export async function takedownDone(env: Env, id: number, now: number): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE oral_deposits SET takedown_done_at = ?2 WHERE recording_id = ?1 AND takedown_needed_at IS NOT NULL AND takedown_done_at IS NULL").bind(id, now).run();
  return r.meta.changes > 0;
}

/** Everything the /admin archive box shows. */
export async function archiveState(env: Env, collection = DEFAULT_COLLECTION) {
  const { recs, segs } = await eligible(env, false);
  const takedowns = (await env.DB.prepare("SELECT recording_id AS id, archive_item AS item, takedown_needed_at AS neededAt FROM oral_deposits WHERE takedown_needed_at IS NOT NULL AND takedown_done_at IS NULL ORDER BY takedown_needed_at").all<{ id: number; item: string | null; neededAt: number }>()).results;
  const swh = [];
  for (const repo of [`https://github.com/${env.CORPUS_REPO}`, CODE_REPO]) {
    const d = await lastSwh(env, repo);
    const done = await env.DB.prepare("SELECT detail FROM archive_deposits WHERE archive = 'swh' AND item = ?1 AND status = 'succeeded' ORDER BY id DESC LIMIT 1").bind(repo).first<{ detail: string | null }>();
    swh.push({ repo, status: d?.status ?? null, requestedAt: d?.created_at ?? null, lastArchived: done ? (JSON.parse(done.detail ?? "{}") as { visit_date?: string | null }).visit_date ?? null : null, browse: `https://archive.softwareheritage.org/browse/origin/?origin_url=${encodeURIComponent(repo)}` });
  }
  const deposited = (await env.DB.prepare("SELECT count(*) AS n FROM oral_deposits WHERE archive = 'paradisec'").first<{ n: number }>())?.n ?? 0;
  return {
    eligible: recs.map((r) => ({ id: r.id, item: itemId(r), title: titleOf(r), choice: r.consent_choice, files: (segs.get(r.id) ?? []).map((s) => ({ name: fileName(collection, r, s), path: s.r2_key })) })),
    collection, deposited, takedowns, swh,
  };
}
