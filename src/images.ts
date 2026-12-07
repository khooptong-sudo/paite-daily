import { reviewerName } from "./access";
import { recordConsent, TERMS } from "./consent";
import { json, type Deps, type Env } from "./types";
import { verifyWriter } from "./writer";
import { limited, note } from "./writings";

// Pictures in long-form writing (plans/editor-v2.md, phase 3). The desk editor shrinks a picture in
// the browser (1600 px, WebP or JPEG, camera data dropped) and posts the bytes here. A picture is
// public only while a published Laikung Pa'n piece uses it; until then only its uploader and the
// reviewers can open it, so nothing reaches readers before a reviewer approves the piece.

const MAX = 3 * 1024 * 1024;
const HOUR = 3_600_000;
const ID = /^[a-z0-9]{20}$/;

function newId(): string {
  const a = "abcdefghijklmnopqrstuvwxyz0123456789", r = crypto.getRandomValues(new Uint8Array(20));
  let s = "";
  for (const x of r) s += a[x % 36];
  return s;
}
function kind(b: Uint8Array): "image/webp" | "image/jpeg" | null {
  if (b.length >= 16 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 16 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

/** POST /write/api/img (a signed-in writer) or /review/api/img (a reviewer): the picture's bytes. */
export async function uploadImage(req: Request, env: Env, uploader: string, now: number): Promise<Response> {
  const from = req.headers.get("Origin");
  if (from !== null && from !== new URL(req.url).origin) return json({ error: "cross_site" }, 403);
  const key = `img:${uploader}`;
  if (await limited(env, key, 60, HOUR, now)) return json({ error: "too_many" }, 429);
  const type = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "image/webp" && type !== "image/jpeg") return json({ error: "bad_type" }, 400);
  if (Number(req.headers.get("content-length") || 0) > MAX) return json({ error: "too_large" }, 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX) return json({ error: "too_large" }, 413);
  if (kind(bytes) !== type) return json({ error: "bad_image" }, 400);
  const id = newId();
  await env.WIKI_FILES.put(`pieces/${id}`, bytes, { httpMetadata: { contentType: type } });
  const rev = uploader.startsWith("r:");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO piece_images (id, uploader, type, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(id, uploader, type, bytes.length, now),
    recordConsent(env, { kind: "piece_image", itemId: id, who: rev ? "reviewer:" + uploader.slice(2) : "writer:" + uploader.slice(2), licence: "permission:show-with-piece", terms: rev ? "A reviewer added this picture with the piece, with the author's permission." : TERMS.pieceImage, method: rev ? "reviewer" : "notice", recordedBy: rev ? uploader.slice(2) : null, at: now }),
  ]);
  await note(env, [key], now);
  return json({ id });
}

/** GET /img/<id>: public while a published piece uses it; otherwise only for its uploader and reviewers. */
export async function serveImage(req: Request, env: Env, deps: Deps, pathname: string, now: number): Promise<Response> {
  const m = /^\/img\/([a-z0-9]{8,40})$/.exec(pathname);
  if (!m || !ID.test(m[1])) return json({ error: "not_found" }, 404);
  const id = m[1];
  const row = await env.DB.prepare("SELECT uploader, type FROM piece_images WHERE id = ?1").bind(id).first<{ uploader: string; type: string }>();
  if (!row) return json({ error: "not_found" }, 404);
  const published = !!(await env.DB.prepare("SELECT 1 AS x FROM writings WHERE status = 'published' AND instr(body, ?1) > 0 LIMIT 1").bind(`img:${id}`).first());
  let allowed = published;
  if (!allowed) {
    const email = await deps.verifyReviewer(req, env).catch(() => null);
    if (email && (await reviewerName(env, email))) allowed = true;
  }
  if (!allowed) {
    const w = await verifyWriter(req, env, now).catch(() => null);
    if (w && row.uploader === `w:${w.id}`) allowed = true;
  }
  if (!allowed) return json({ error: "not_found" }, 404);
  const obj = await env.WIKI_FILES.get(`pieces/${id}`);
  if (!obj) return json({ error: "not_found" }, 404);
  return new Response(obj.body, {
    headers: {
      "content-type": row.type,
      "cache-control": published ? "public, max-age=86400" : "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}
