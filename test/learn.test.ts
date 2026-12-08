import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import learnJs from "../public/learn.js?raw";
import { dtop } from "../src/dtop";
import { graceStreak, levelFor, normalise, oneOff, wordCount } from "../src/learn";
import { addSentences, call, fakeDeps, makeAccount, NOW } from "./helpers";

let n = 0;
async function verified(english: string, paite: string, decision = "accept") {
  const [sid] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', ?2, 'both', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'rev@example.org', ?4, ?2, ?3) RETURNING id").bind(sid, a!.id, paite, decision).first<{ id: number }>();
  return { sid, rid: r!.id };
}
async function clip(v: { sid: number; rid: number }, status = "accepted") {
  const r = await env.DB.prepare(
    "INSERT INTO recordings (review_id, sentence_id, paite, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent, status) VALUES (?1, ?2, 'x', ?3, null, ?4, 'audio/webm', 4000, 2500, 'CC-BY-4.0', ?5) RETURNING id",
  ).bind(v.rid, v.sid, "phone" + ++n, "k/" + n, status).first<{ id: number }>();
  return r!.id;
}
const words = (k: number, tag: string) => Array.from({ length: k }, (_, i) => `${tag}${i}`).join(" ");
const day = (d: string) => fakeDeps({ now: () => Date.parse(d + "T10:00:00Z") });
const today = (level: number, d = "2026-12-07") => call(`/api/learn/today?level=${level}`, {}, day(d)).then((r) => r.json() as Promise<any>);

async function seed(count = 12) {
  const ids: { sid: number; rid: number }[] = [];
  for (let i = 0; i < count; i++) ids.push(await verified(`English line ${words(2 + (i % 4), "e" + i + "x")}`, words(2 + (i % 4), "p" + i + "x")));
  return ids;
}

describe("/learn page", () => {
  it("renders with the top bar and the lesson script", async () => {
    const res = await call("/learn");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(dtop("learn"));
    expect(html).toContain('<script src="/learn.js">');
    expect(html).toContain("<h1>Learn</h1>");
  });
  it("is a worker-first route", () => {
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/learn"/);
  });
  it("the top bar links to it", () => {
    expect(dtop("")).toContain('href="/learn"');
    expect(dtop("learn")).toContain('aria-current="page"');
  });
  it("the client mirrors the helpers", () => {
    expect(learnJs).toContain("/api/learn/today");
    expect(learnJs).toContain("graceStreak");
  });
});

describe("/api/learn/today", () => {
  it("is empty but fine with no data, and needs no session", async () => {
    const res = await call("/api/learn/today", {}, day("2026-12-07"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await res.json()).toMatchObject({ date: "2026-12-07", level: 1, items: [] });
  });
  it("gives 5 items, choices hold the answer once, and only verified pairs", async () => {
    await seed(12);
    await verified("Rejected line one two", "rej a b", "reject");
    const [sid] = await addSentences("Unreviewed line one two");
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', 'unrev a b', 'both', 'accepted')").bind(sid).run();
    const undone = await verified("Undone line one two", "und a b");
    await env.DB.prepare("UPDATE reviews SET undone_at = 1 WHERE id = ?1").bind(undone.rid).run();
    const d = await today(2);
    expect(d.items).toHaveLength(5);
    for (const it of d.items) {
      expect(it.choices).toHaveLength(3);
      expect(it.choices.filter((c: string) => c === it.english)).toHaveLength(1);
      expect(it.choices[it.answerIndex]).toBe(it.english);
      expect(new Set(it.choices.map((c: string) => c.toLowerCase())).size).toBe(3);
    }
    const all = JSON.stringify(d);
    for (const bad of ["Rejected", "rej a b", "Unreviewed", "unrev", "Undone", "und a b"]) expect(all).not.toContain(bad);
  });
  it("is the same for the same date and level, and differs on another date", async () => {
    await seed(16);
    const a = await today(1), b = await today(1), c = await today(1, "2026-12-08");
    expect(b).toEqual(a);
    expect(c.items.map((i: any) => i.id)).not.toEqual(a.items.map((i: any) => i.id));
  });
  it("respects the length bands", async () => {
    for (let i = 0; i < 6; i++) await verified(`Short english line ${i} here`, words(1 + i * 3, "w" + i + "x")); // 1,4,7,10,13,16 words
    const bands: Record<number, [number, number]> = { 1: [2, 5], 2: [3, 8], 3: [5, 14] };
    for (const lv of [1, 2, 3]) {
      const d = await today(lv);
      expect(d.items.length).toBeGreaterThan(0);
      for (const it of d.items) { const k = wordCount(it.paite); expect(k).toBeGreaterThanOrEqual(bands[lv][0]); expect(k).toBeLessThanOrEqual(bands[lv][1]); }
    }
  });
  it("sets audio only for accepted recordings, and prefers recorded lines", async () => {
    const ids = await seed(12);
    const a = await clip(ids[0]);
    await clip(ids[1], "pending");
    await clip(ids[2], "rejected");
    const withAudio = new Set<number>();
    for (const dt of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]) {
      const d = await today(1, dt);
      for (const it of d.items) {
        if (it.audio) { expect(it.audio).toBe(`/audio/${a}`); expect(it.id).toBe(ids[0].sid); withAudio.add(it.id); }
        expect([ids[1].sid, ids[2].sid].includes(it.id) && it.audio).toBeFalsy();
      }
    }
    expect(withAudio.size).toBe(1);
  });
});

describe("lesson helpers", () => {
  it("normalise and word count", () => {
    expect(normalise("  Ka  DAM, hi! ")).toBe("ka dam hi");
    expect(wordCount(" a  b c ")).toBe(3);
  });
  it("one letter off counts", () => {
    expect(oneOff("Ka dam hi", "ka dam hi.")).toBe(true);
    expect(oneOff("ka dam hi", "ka dan hi")).toBe(true);
    expect(oneOff("ka dam hi", "ka da hi")).toBe(true);
    expect(oneOff("ka dam hi", "ka damm hi")).toBe(true);
    expect(oneOff("ka dam hi", "ka dan hu")).toBe(false);
    expect(oneOff("ka dam hi", "ka dam")).toBe(false);
  });
  it("grace streak: one miss in 7 keeps it, two break it", () => {
    const t = "2026-12-07";
    expect(graceStreak([], t)).toBe(0);
    expect(graceStreak(["2026-12-07", "2026-12-06", "2026-12-05"], t)).toBe(3);
    expect(graceStreak(["2026-12-06", "2026-12-05"], t)).toBe(2);
    expect(graceStreak(["2026-12-07", "2026-12-06", "2026-12-04", "2026-12-03"], t)).toBe(4);
    expect(graceStreak(["2026-12-07", "2026-12-04", "2026-12-03"], t)).toBe(1);
  });
  it("level thresholds", () => {
    expect([0, 4, 5, 14, 15, 99].map(levelFor)).toEqual([1, 1, 2, 2, 3, 3]);
  });
});

import { teachable } from "../src/learn";
describe("teachable", () => {
  it("leaves out answers that list alternatives", () => {
    expect(teachable("Ka bike a hong pai.")).toBe(true);
    expect(teachable("Khristmas nuam or Christmas Chibai")).toBe(false);
    expect(teachable("Chibai / Lungdam")).toBe(false);
    expect(teachable("Chibai (formal)")).toBe(false);
  });
});

// ---- progress on the account (plan 044)
const asOf = (d: string, hh = "10") => fakeDeps({ now: () => Date.parse(`${d}T${hh}:00:00Z`) });
const L = (path: string, cookie: string | false, d: string, body?: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: body === undefined ? "GET" : "POST", headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, asOf(d));
const dayBack = (from: string, n: number) => new Date(Date.parse(from + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

describe("/api/learn account routes", () => {
  it("need an account", async () => {
    expect((await L("/api/learn/me", false, "2026-12-07")).status).toBe(401);
    expect((await L("/api/learn/done", false, "2026-12-07", { day: "2026-12-07", level: 1 })).status).toBe(401);
    expect((await L("/api/learn/sync", false, "2026-12-07", { days: [] })).status).toBe(401);
  });
  it("done takes today and yesterday only, and the same day twice counts once", async () => {
    const a = await makeAccount({});
    expect((await L("/api/learn/done", a.cookie, "2026-12-07", { day: "2026-12-07", level: 1, score: 80 })).status).toBe(200);
    expect((await L("/api/learn/done", a.cookie, "2026-12-07", { day: "2026-12-07", level: 2, score: 100 })).status).toBe(200);
    expect((await L("/api/learn/done", a.cookie, "2026-12-07", { day: "2026-12-06", level: 1 })).status).toBe(200); // a phone just past midnight
    for (const bad of [{ day: "2026-12-05", level: 1 }, { day: "2026-12-08", level: 1 }, { day: "2026-12-07", level: 4 }, { day: "2026-12-07", level: 1, score: 101 }, { day: "x", level: 1 }, { level: 1 }]) {
      expect((await L("/api/learn/done", a.cookie, "2026-12-07", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    const me = (await (await L("/api/learn/me", a.cookie, "2026-12-07")).json()) as any;
    expect(me).toMatchObject({ days: ["2026-12-06", "2026-12-07"], lessons: 2, streak: 2, level: 1, pick: 0, badges: { contributor: false, reviewer: false } });
    expect(await env.DB.prepare("SELECT level, score FROM learn_days WHERE day = '2026-12-07'").first()).toEqual({ level: 1, score: 80 }); // the first run counted
  });
  it("done from another site is refused", async () => {
    const a = await makeAccount({});
    expect((await L("/api/learn/done", a.cookie, "2026-12-07", { day: "2026-12-07", level: 1 }, { Origin: "https://evil.example" })).status).toBe(403);
  });
  it("sync merges once, skips future and bad dates, and keeps at most 400", async () => {
    const a = await makeAccount({});
    const many = Array.from({ length: 450 }, (_, i) => dayBack("2026-12-07", i));
    const r = await L("/api/learn/sync", a.cookie, "2026-12-07", { days: [...many, "2026-12-08", "2027-01-01", "2026-02-30", "nope", 5, null, "2026-12-07"], pick: 2 });
    const d = (await r.json()) as any;
    expect(d.lessons).toBe(400);
    expect(d.days).toHaveLength(400);
    expect(d.days.at(-1)).toBe("2026-12-07");
    expect(d.days).not.toContain("2026-12-08");
    expect(d.pick).toBe(2);
    expect(d.level).toBe(3);
    expect(d.streak).toBe(400);
    // merging again changes nothing
    expect(((await (await L("/api/learn/sync", a.cookie, "2026-12-07", { days: many.slice(0, 5), pick: 2 })).json()) as any).lessons).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM learn_days WHERE level = 1 AND score IS NULL").first()).toEqual({ n: 400 });
  });
  it("me gives the streak (with the grace rule) and level from the days", async () => {
    const a = await makeAccount({});
    await L("/api/learn/sync", a.cookie, "2026-12-07", { days: ["2026-12-07", "2026-12-06", "2026-12-04", "2026-12-03", "2026-12-02"] });
    const me = (await (await L("/api/learn/me", a.cookie, "2026-12-07")).json()) as any;
    expect(me).toMatchObject({ lessons: 5, streak: 5, level: 2 });
    const gone = (await (await L("/api/learn/me", a.cookie, "2026-12-20")).json()) as any;
    expect(gone.streak).toBe(0);
  });
  it("badge 4 once something sent went into a dataset, badge 5 for a reviewer", async () => {
    const a = await makeAccount({}), rev = await makeAccount({ email: "rev@example.org" });
    const [sid] = await addSentences("Water.");
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id) VALUES (?1, 'p', 'Tui', 'both', 'new', ?2)").bind(sid, a.id).run();
    expect(((await (await L("/api/learn/me", a.cookie, "2026-12-07")).json()) as any).badges).toEqual({ contributor: false, reviewer: false });
    await env.DB.prepare("UPDATE answers SET status = 'accepted'").run();
    expect(((await (await L("/api/learn/me", a.cookie, "2026-12-07")).json()) as any).badges).toEqual({ contributor: true, reviewer: false });
    expect(((await (await L("/api/learn/me", rev.cookie, "2026-12-07")).json()) as any).badges).toEqual({ contributor: false, reviewer: true });
  });
});

describe("graceStreak, server and client", () => {
  const src = learnJs.match(/const dayNo = [\s\S]*?return streak;\n {2}};/)![0];
  const client = new Function(`${src}; return graceStreak;`)() as (d: string[], t: string) => number;
  it("agree on the shared cases", () => {
    const t = "2026-12-07";
    const cases: [string[], number][] = [
      [[], 0],
      [["2026-12-07", "2026-12-06", "2026-12-05"], 3],
      [["2026-12-06", "2026-12-05"], 2],
      [["2026-12-07", "2026-12-06", "2026-12-04", "2026-12-03"], 4], // one day missed in 7 keeps it
      [["2026-12-07", "2026-12-04", "2026-12-03"], 1], // two missed breaks it
      [["2026-12-07", "2026-12-05", "2026-12-03", "2026-12-02"], 2],
      [["2026-12-01"], 0],
    ];
    for (const [days, want] of cases) {
      expect(graceStreak(days, t), days.join()).toBe(want);
      expect(client(days, t), days.join()).toBe(want);
    }
  });
});
