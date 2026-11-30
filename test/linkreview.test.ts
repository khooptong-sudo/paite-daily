import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, fakeDeps, NOW } from "./helpers";
import { getSameOpposite } from "../src/sameopposite";

// Same & Opposite after approval (src/words.ts handleCheckedLinks): edit, remove, and the shared groups.
const REV = "rev@example.org";
const d = () => fakeDeps({ now: () => NOW, verifyReviewer: async () => REV });
const post = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) }, d());
const get = (path: string) => call(path, {}, d());
async function approved(paite: string, other: string, kind: "same" | "opposite") {
  const r = await env.DB.prepare("INSERT INTO word_links (paite, other, kind, phone_id, status, reviewed_by, pair_key) VALUES (?1, ?2, ?3, 'p', 'approved', 'Rev', ?4) RETURNING id")
    .bind(paite, other, kind, [paite.toLowerCase(), other.toLowerCase()].sort().join("\u0001")).first<{ id: number }>();
  return r!.id;
}
async function word(paite: string, english: string) {
  await env.DB.prepare("INSERT INTO glossary (paite, english, source) VALUES (?1, ?2, 'contributed')").bind(paite, english).run();
}

describe("checked pairs", () => {
  it("can be corrected, with the old words logged", async () => {
    const id = await approved("Le", "Suah lam", "opposite");
    const r = await post("/review/api/links/edit", { id, paite: "Suah lam", other: "Tum lam", kind: "opposite" });
    expect(r.status).toBe(200);
    const row = await env.DB.prepare("SELECT paite, other, kind, status FROM word_links WHERE id = ?1").bind(id).first<Record<string, string>>();
    expect(row).toMatchObject({ paite: "Suah lam", other: "Tum lam", kind: "opposite", status: "approved" });
    const log = await env.DB.prepare("SELECT action, old_paite, old_other FROM link_log WHERE link_id = ?1").bind(id).first<Record<string, string>>();
    expect(log).toMatchObject({ action: "edit", old_paite: "Le", old_other: "Suah lam" });
  });
  it("refuses a correction into an existing checked pair, or two equal words", async () => {
    await approved("Pia", "La", "opposite");
    const id = await approved("Kai", "Sawn", "opposite");
    expect((await post("/review/api/links/edit", { id, paite: "la", other: "PIA", kind: "opposite" })).status).toBe(409);
    expect((await post("/review/api/links/edit", { id, paite: "Kai", other: "kai", kind: "same" })).status).toBe(400);
  });
  it("can be removed, and then no longer shows", async () => {
    const id = await approved("Innkuan", "Sungkuan", "same");
    expect((await post("/review/api/links/remove", { id })).status).toBe(200);
    const list = await (await get("/review/api/links/approved")).json<{ links: { id: number }[] }>();
    expect(list.links.some((l) => l.id === id)).toBe(false);
    expect(await env.DB.prepare("SELECT action FROM link_log WHERE link_id = ?1").bind(id).first("action")).toBe("remove");
  });
});

describe("words sharing an English meaning", () => {
  it("confirming a group makes checked pairs and takes it off the shared list", async () => {
    await word("Nung in", "After"); await word("Zoh in", "After");
    let groups = (await (await get("/review/api/links/shared")).json<{ groups: { key: string; words: string[] }[] }>()).groups;
    const g = groups.find((x) => x.key === "after")!;
    expect(g.words.sort()).toEqual(["Nung in", "Zoh in"]);
    expect((await post("/review/api/links/shared/confirm", { key: "after", words: g.words })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM word_links WHERE kind = 'same' AND status = 'approved' AND lower(paite) IN ('nung in', 'zoh in')").first("n")).toBe(1);
    groups = (await (await get("/review/api/links/shared")).json<{ groups: { key: string; words: string[] }[] }>()).groups;
    expect(groups.some((x) => x.key === "after")).toBe(false);
    expect((await getSameOpposite(env)).shared.some((x) => x.key === "after")).toBe(false);
  });
  it("setting a group aside hides it from review and the public page", async () => {
    await word("In", "And"); await word("Leh", "And");
    expect((await post("/review/api/links/shared/dismiss", { key: "and" })).status).toBe(200);
    expect((await getSameOpposite(env)).shared.some((x) => x.key === "and")).toBe(false);
  });
  it("needs at least two words from the group", async () => {
    await word("Mun", "Area"); await word("Mun huamsung", "Area");
    expect((await post("/review/api/links/shared/confirm", { key: "area", words: ["Mun"] })).status).toBe(400);
    expect((await post("/review/api/links/shared/confirm", { key: "area", words: ["Mun", "Not in group"] })).status).toBe(400);
  });
});
