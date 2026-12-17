import { AwsClient } from "aws4fetch";
import type { Env } from "./types";
const MAX_OBJECTS = 150;
const MAX_BYTES = 400 * 1024 * 1024;
const KEEP_MS = 30 * 86400000;
const MULTIPART_OVER = 64 * 1024 * 1024, PART = 32 * 1024 * 1024; // B2 parts: 5 MB to 5 GB each
type OffsiteResult = { dumps: number; files: number; bytes: number; remaining: number; deleted: number };
/**
 * Nightly copy of the D1 dumps and every R2 file to Backblaze B2, so losing Cloudflare does not lose the data.
 * Throws, naming the settings, if any of the five B2 settings is missing, so the run is logged as failed
 * and alerts like any other failure instead of skipping without a trace. Deleting in R2 never deletes in B2.
 */
export async function runOffsite(env: Env, now: number, fetcher: typeof fetch = fetch): Promise<OffsiteResult> {
  const { B2_KEY_ID, B2_APP_KEY, B2_ENDPOINT, B2_BUCKET, B2_REGION } = env;
  // Names only, never values: this text goes into job_runs, the /review banner and the alert email.
  const missing = Object.entries({ B2_KEY_ID, B2_APP_KEY, B2_ENDPOINT, B2_BUCKET, B2_REGION }).filter(([, v]) => !v).map(([k]) => k);
  if (!B2_KEY_ID || !B2_APP_KEY || !B2_ENDPOINT || !B2_BUCKET || !B2_REGION) throw new Error(`Offsite backup not configured: missing ${missing.join(", ")}`);
  const aws = new AwsClient({ accessKeyId: B2_KEY_ID, secretAccessKey: B2_APP_KEY, service: "s3", region: B2_REGION });
  const base = `${B2_ENDPOINT.replace(/\/$/, "")}/${B2_BUCKET}`;
  // R2 keys can hold spaces or non-ASCII letters: encode each part of the path, never the slashes or the query.
  const enc = (path: string) => path.startsWith("?") ? path : path.split("/").map(encodeURIComponent).join("/");
  const unxml = (t: string) => t.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e]!);
  const call = async (method: string, path: string, init: RequestInit = {}, query = ""): Promise<Response> => {
    const res = await fetcher(await aws.sign(`${base}/${enc(path)}${query}`, { method, ...init }));
    if (!res.ok) throw new Error(`B2 ${method} failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  // A streamed upload that B2 refuses (wrong key, wrong bucket) can end as a bare "Network connection lost",
  // and so can a dropped connection. Try once more from a fresh read of R2, then name the file in the error.
  // Big files (books are 200+ MB) go up in parts: one long streamed PUT drops mid-way, and a dropped part is
  // retried alone from a ranged read of R2 instead of starting the whole file again.
  const multipart = async (path: string, bucket: R2Bucket, key: string, first: R2ObjectBody) => {
    const size = first.size, type = first.httpMetadata?.contentType || "application/octet-stream";
    await first.body.cancel();
    const created = await (await call("POST", path, { headers: { "content-type": type } }, "?uploads")).text();
    const id = unxml(/<UploadId>([^<]+)<\/UploadId>/.exec(created)?.[1] ?? "");
    if (!id) throw new Error(`B2 POST ${path} gave no upload id`);
    const q = (n?: number) => `?${n ? `partNumber=${n}&` : ""}uploadId=${encodeURIComponent(id)}`;
    const etags: string[] = [];
    try {
      for (let n = 1, offset = 0; offset < size; n++, offset += PART) {
        const length = Math.min(PART, size - offset);
        for (let attempt = 1; ; attempt++) {
          const part = await bucket.get(key, { range: { offset, length } });
          if (!part) throw new Error(`R2 ${key} vanished during upload`);
          try {
            const res = await call("PUT", path, { headers: { "x-amz-content-sha256": "UNSIGNED-PAYLOAD" }, body: part.body.pipeThrough(new FixedLengthStream(length)) }, q(n));
            etags.push(res.headers.get("etag") ?? "");
            break;
          } catch (e) {
            if (/^Error: B2 /.test(String(e)) || attempt >= 3) throw new Error(`B2 PUT ${path} part ${n} (${length} bytes of ${size}) failed: ${String(e)}`);
          }
        }
      }
      const xml = `<CompleteMultipartUpload>${etags.map((t, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const done = await (await call("POST", path, { headers: { "content-type": "application/xml" }, body: xml }, q())).text();
      if (/<Error>/.test(done)) throw new Error(`B2 complete ${path} failed: ${done.slice(0, 200)}`);
    } catch (e) {
      await call("DELETE", path, {}, q()).catch(() => {});
      throw e;
    }
  };
  const put = async (path: string, bucket: R2Bucket, key: string, first: R2ObjectBody) => {
    if (first.size > MULTIPART_OVER) return multipart(path, bucket, key, first);
    let o: R2ObjectBody | null = first;
    for (let attempt = 1; ; attempt++) {
      const headers = { "content-type": o.httpMetadata?.contentType || "application/octet-stream", "x-amz-content-sha256": "UNSIGNED-PAYLOAD" };
      try {
        await call("PUT", path, { headers, body: o.body.pipeThrough(new FixedLengthStream(o.size)) });
        return;
      } catch (e) {
        if (/^Error: B2 /.test(String(e))) throw e; // B2 answered with an error status: retrying will not help
        if (attempt >= 2) throw new Error(`B2 PUT ${path} (${o.size} bytes) failed twice: ${String(e)}`);
        o = await bucket.get(key);
        if (!o) return;
      }
    }
  };
  // A small signed request first, so a wrong key, bucket or region shows B2's own answer, not a lost connection.
  await call("GET", "?list-type=2&max-keys=1");
  const r: OffsiteResult = { dumps: 0, files: 0, bytes: 0, remaining: 0, deleted: 0 };
  const day = new Date(now).toISOString().slice(0, 10);

  for (const [bucket, dir] of [[env.AUDIO, "db"], [env.WIKI_FILES, "wiki"]] as const) {
    const names: string[] = [];
    for (let cursor: string | undefined; ;) {
      const page = await bucket.list({ prefix: "backups/", cursor });
      names.push(...page.objects.map((x) => x.key));
      if (!page.truncated) break;
      cursor = page.cursor;
    }
    const src = names.includes(`backups/${day}.json.gz`) ? `backups/${day}.json.gz` : names.sort().pop();
    if (!src) continue;
    const o = await bucket.get(src);
    if (!o) continue;
    const dest = `${dir}/${src.slice("backups/".length)}`;
    const head = await fetcher(await aws.sign(`${base}/${enc(dest)}`, { method: "HEAD" }));
    if (head.ok && Number(head.headers.get("content-length")) === o.size) { await o.body.cancel(); continue; }
    await put(dest, bucket, src, o);
    r.dumps++;
    r.bytes += o.size;
  }

  const bytesAtFiles = r.bytes;
  for (const [bucket, name] of [[env.AUDIO, "audio"], [env.WIKI_FILES, "wiki"]] as const) {
    const done = new Map((await env.DB.prepare("SELECT key, etag FROM offsite_copies WHERE bucket = ?1").bind(name).all<{ key: string; etag: string }>()).results.map((x) => [x.key, x.etag]));
    for (let cursor: string | undefined; ;) {
      const page = await bucket.list({ cursor });
      for (const x of page.objects) {
        if (x.key.startsWith("backups/") || done.get(x.key) === x.etag) continue;
        if (r.files >= MAX_OBJECTS || (r.bytes - bytesAtFiles + x.size > MAX_BYTES && r.files > 0)) { r.remaining++; continue; }
        const o = await bucket.get(x.key);
        if (!o) continue;
        await put(`files/${name}/${x.key}`, bucket, x.key, o);
        await env.DB.prepare("INSERT INTO offsite_copies (bucket, key, etag, size, copied_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (bucket, key) DO UPDATE SET etag = ?3, size = ?4, copied_at = ?5")
          .bind(name, x.key, o.etag, o.size, now).run();
        r.files++;
        r.bytes += o.size;
      }
      if (!page.truncated) break;
      cursor = page.cursor;
    }
  }

  // Keep every dump from the last 30 days and the one dated the 1st of each month forever.
  for (const dir of ["db", "wiki"]) {
    for (let token: string | undefined; ;) {
      const q = `list-type=2&prefix=${dir}/${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
      const xml = await (await call("GET", `?${q}`)).text();
      for (const [, raw] of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const key = unxml(raw);
        const m = /(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(key);
        if (!m || m[1].endsWith("-01") || Date.parse(m[1]) >= Date.parse(day) - KEEP_MS) continue;
        await call("DELETE", key);
        r.deleted++;
      }
      const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
      token = next && unxml(next);
      if (!token) break;
    }
  }
  return r;
}
