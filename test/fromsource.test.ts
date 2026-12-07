import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, fakeDeps, NOW } from "./helpers";
import { addChunks, addSource } from "../src/kb";

// Publishing an approved wiki source on Laikung Pa'n under its author's name (src/writings.ts publishFromSource).
const OWNER = "owner@example.org";
const as = (who: string) => fakeDeps({ now: () => NOW, verifyReviewer: async () => who });
const get = (path: string, who = OWNER) => call(path, {}, as(who));
const post = (path: string, body: unknown, who = OWNER) => call(path, { method: "POST", body: JSON.stringify(body) }, as(who));

async function source(title: string, author: string, status: "approved" | "pending" = "approved") {
  const id = await addSource(env, { kind: "article", title, author, publisher: null, year: null, url: null, language: "pck", rights: "permission", rights_note: null, exportable: 0, trust: 2 } as never, "rev@example.org", NOW);
  await addChunks(env, id, [{ text: "First part.\nA second line.", locator: null }, { text: "Second part.", locator: null }] as never);
  if (status === "approved") await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved' WHERE id = ?1").bind(id).run();
  return id;
}

describe("publish a wiki source on Laikung Pa'n", () => {
  it("gives the source's text, joined from its passages", async () => {
    const id = await source("Lamka Vs. Churachandpur", "Pu Vungzamuan Valte");
    const r = await get(`/review/api/writings/from-source?id=${id}`);
    expect(r.status).toBe(200);
    const j = await r.json<{ body: string; published: string | null; owner: boolean; source: { title: string } }>();
    expect(j.body).toBe("First part.\nA second line.\n\nSecond part.");
    expect(j.published).toBeNull();
    expect(j.owner).toBe(true);
    expect(j.source.title).toBe("Lamka Vs. Churachandpur");
  });

  it("publishes under a new author profile that nobody can sign in to, once", async () => {
    const id = await source("Paite Te Kuate Ahi Ua! (Paite)", "Pu Vungzamuan Valte");
    const r = await post("/review/api/writings/from-source", { sourceId: id, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "Vungzamuan Valte", honorific: "Pu", title: "Paite Te Kuate Ahi Ua!", body: "# Part One\n\nText.", kind: "article", lang: "pck" });
    expect(r.status).toBe(200);
    const { id: pieceId, slug } = await r.json<{ id: number; slug: string }>();
    expect(slug).toBe(`paite-te-kuate-ahi-ua-${pieceId}`);
    const row = await env.DB.prepare("SELECT w.status, w.licence, w.kb_source_id, r.email, r.honorific, r.name FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.id = ?1").bind(pieceId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "published", licence: "permission", kb_source_id: id, honorific: "Pu", name: "Vungzamuan Valte" });
    expect(String(row!.email)).toMatch(/@authors\.invalid$/);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM writer_passwords WHERE writer_id = (SELECT writer_id FROM writings WHERE id = ?1)").bind(pieceId).first("n")).toBe(0);
    const page = await (await call(`/writings/${slug}`, {}, as(OWNER))).text();
    expect(page).toContain("<h2>Part One</h2>");
    expect(page).toContain("Published here with the permission of Pu Vungzamuan Valte");
    // A second publish of the same source is refused; the source page now points at the piece.
    const again = await post("/review/api/writings/from-source", { sourceId: id, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "X Y", title: "Again", body: "x", kind: "article", lang: "pck" });
    expect(again.status).toBe(409);
    expect((await (await get(`/review/api/writings/from-source?id=${id}`)).json<{ published: string }>()).published).toBe(slug);
  });

  it("can publish under an existing author, who then shows in the author list", async () => {
    const first = await source("One", "Pi Ngaih");
    const r1 = await post("/review/api/writings/from-source", { sourceId: first, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "Ngaih Lun", honorific: "Pi", title: "One", body: "Text one.", kind: "poem", lang: "pck" });
    const writer = (await env.DB.prepare("SELECT writer_id FROM writings WHERE id = ?1").bind((await r1.json<{ id: number }>()).id).first<{ writer_id: number }>())!.writer_id;
    const list = await (await get("/review/api/writings/authors")).json<{ authors: { id: number; name: string; profile: boolean; pieces: number }[] }>();
    expect(list.authors.find((a) => a.id === writer)).toMatchObject({ name: "Ngaih Lun", profile: true, pieces: 1 });
    const second = await source("Two", "Pi Ngaih");
    expect((await post("/review/api/writings/from-source", { sourceId: second, evidence: "WhatsApp from the author, 3 Dec 2026", writerId: writer, title: "Two", body: "Text two.", kind: "article", lang: "en" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM writings WHERE writer_id = ?1 AND status = 'published'").bind(writer).first("n")).toBe(2);
  });

  it("only the owner publishes, and only approved sources", async () => {
    const pending = await source("Not yet", "Someone", "pending");
    expect((await post("/review/api/writings/from-source", { sourceId: pending, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "Some One", title: "Not yet", body: "x", kind: "article", lang: "pck" })).status).toBe(409);
    const ok = await source("Approved", "Someone");
    expect((await post("/review/api/writings/from-source", { sourceId: ok, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "Some One", title: "Approved", body: "x", kind: "article", lang: "pck" }, "rev@example.org")).status).toBe(403);
    expect((await post("/review/api/writings/from-source", { sourceId: ok, evidence: "WhatsApp from the author, 3 Dec 2026", authorName: "S", title: "Approved", body: "x", kind: "article", lang: "pck" })).status).toBe(400);
  });
});
