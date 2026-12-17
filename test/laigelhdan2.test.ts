import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { addSentences, call, fakeDeps, makeAccount, NOW, PHONE_A, PHONE_B, session } from "./helpers";
import { forgetStyleCache, publicRules } from "../src/laigelhdan";
import { loadCollections, renderCollections } from "../src/collections";
import { clearRulesCache } from "../src/rules";
import { clearSpellingCache } from "../src/spelling";

// Laigelhdan part B (plans/063): the rulebook shows up in the rest of the site, and only when there are public rules.
const REV = "rev@example.org";
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });
const api = (path: string, body?: unknown) => call(`/review/api/style${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev());
const text = async (path: string) => (await call(path)).text();
const PAIRS = [{ right: "tui", wrong: "tuy", note: "Write tui." }, { right: "daam", wrong: "dam", note: "Long a." }];
const base = { title: "TUI rule", body: "Write *tui*.", author: "Pa Test", source: "WhatsApp group", source_date: "2026-12-02", examples: PAIRS };
async function make(extra: Record<string, unknown> = {}, publish = true) {
  const r = await (await api("", { ...base, consent: "given", consent_note: "Agreed", ...extra })).json<{ id: number; slug: string }>();
  if (publish) expect((await api(`/${r.id}/approve`, {})).status).toBe(200);
  return r;
}
const spell = async (t: string) => (await call("/api/spelling", { method: "POST", body: JSON.stringify({ text: t }), session: await session(PHONE_A) })).json<any>();

beforeEach(async () => {
  await env.DB.batch(["style_rule_edits", "style_examples", "style_rules"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  forgetStyleCache(); clearRulesCache(); clearSpellingCache();
});

describe("no public rules: everything is as before", () => {
  it("shows nothing on word pages, learn, teach, daily, spelling or the dataset", async () => {
    await make({ title: "Draft only" }, false);
    await make({ title: "Pending", consent: "pending", consent_note: "" }, false);
    for (const p of ["/dictionary/tui", "/learn", "/teach"]) {
      const t = await text(p);
      expect(t).not.toContain("how Paite is written");
      expect(t).not.toContain("Writing rules");
    }
    const d = await (await call("/api/daily")).json<Record<string, unknown>>();
    expect("tip" in d).toBe(false);
    expect(Object.keys(await spell("tuy dam"))).toEqual(["words", "unseen"]);
    const files = renderCollections(await loadCollections(env));
    expect(files.find((f) => f.path === "style/rules.jsonl")).toMatchObject({ content: "", items: 0 });
    expect((await call("/laigelhdan/draft-only/print")).status).toBe(404);
  });
});

describe("with a public rule", () => {
  it("adds a spelling hint for the not-right form", async () => {
    const r = await make();
    const j = await spell("Na tuy hi, a dam");
    expect(j.hints).toEqual([
      { wrong: "tuy", right: "tui", rule: { slug: r.slug, title: "TUI rule" } },
      { wrong: "dam", right: "daam", rule: { slug: r.slug, title: "TUI rule" } },
    ]);
    expect(j.words).toBeTruthy();
    expect("hints" in (await spell("Na tui hi"))).toBe(false);
  });

  it("lists the rule on the word page, the rule page has the quiz and a print link, /print has the key", async () => {
    const r = await make();
    const word = await text("/dictionary/tui");
    expect(word).toContain("Writing rules");
    expect(word).toContain(`href="/laigelhdan/${r.slug}"`);
    expect(await text("/dictionary/water")).not.toContain("Writing rules");
    const page = await text(`/laigelhdan/${r.slug}`);
    expect(page).toContain("Check yourself");
    expect(page.match(/class="lg-q"/g)).toHaveLength(2);
    expect(page).toContain(`/laigelhdan/${r.slug}/print`);
    expect(page).toContain("/laigelhdan.js");
    const pr = await text(`/laigelhdan/${r.slug}/print`);
    expect(pr).toContain("Which is right?");
    expect(pr).toContain("Answer key");
    expect(pr).toContain("Rule by Pa Test, WhatsApp group. CC BY 4.0.");
    expect(await text("/learn")).toContain("how Paite is written");
    expect(await text("/teach")).toContain("how Paite is written");
  });

  it("a rule with one pair has no quiz", async () => {
    const r = await make({ title: "One pair", examples: [PAIRS[0]] });
    expect(await text(`/laigelhdan/${r.slug}`)).not.toContain("Check yourself");
  });

  it("gives /api/daily a tip, and the dataset a rules file", async () => {
    const r = await make();
    const d = await (await call("/api/daily")).json<any>();
    expect(d.tip).toMatchObject({ title: "TUI rule", slug: r.slug });
    expect(d.tip.examples).toHaveLength(2);
    const f = renderCollections(await loadCollections(env));
    const rules = f.find((x) => x.path === "style/rules.jsonl")!;
    expect(rules.items).toBe(1);
    expect(JSON.parse(rules.content.trim())).toMatchObject({ slug: r.slug, author: "Pa Test", licence: "CC-BY-4.0", examples: PAIRS });
    expect(f.find((x) => x.path === "style/README.md")!.content).toContain("rules.jsonl");
  });

  it("never lets a draft, pending or withdrawn rule through", async () => {
    await make({ title: "Hidden draft", examples: [{ right: "zzz", wrong: "zz", note: "" }, { right: "yyy", wrong: "yy", note: "" }] }, false);
    await make({ title: "Hidden pending", consent: "pending", consent_note: "", examples: [{ right: "zzz", wrong: "zz", note: "" }] }, false);
    const w = await make({ title: "Hidden withdrawn", examples: [{ right: "zzz", wrong: "zz", note: "" }] });
    await api(`/${w.id}/withdraw`, { reason: "x" });
    forgetStyleCache();
    expect(await publicRules(env, NOW)).toEqual([]);
    expect("hints" in (await spell("zz yy"))).toBe(false);
    expect("tip" in (await (await call("/api/daily")).json<any>())).toBe(false);
    expect(renderCollections(await loadCollections(env)).find((f) => f.path === "style/rules.jsonl")!.items).toBe(0);
    expect(await text("/dictionary/tui")).not.toContain("Writing rules");
  });
});

describe("tagging a correction", () => {
  async function card() {
    const [id] = await addSentences(`Greeting ${Math.random()}`);
    await call("/api/answer", { method: "POST", session: await session(PHONE_A), body: JSON.stringify({ sentenceId: id, paite: "Na dam hia?", register: "both" }) });
    await call("/api/answer", { method: "POST", session: await session(PHONE_B), body: JSON.stringify({ sentenceId: id, paite: "Na dam", register: "both" }) });
    const next = await (await call("/review/api/next", {}, rev())).json<{ answers: { id: number }[] }>();
    const ids = next.answers.map((a) => a.id);
    return (extra: Record<string, unknown>) => call("/review/api/decide", { method: "POST", body: JSON.stringify({ sentenceId: id, answerIds: ids, decision: "accept", answerId: ids[0], finalPaite: "Na daam hia?", ...extra }) }, rev());
  }

  it("stores style_rule_id for an approved rule; 400 for a draft or an unknown rule; /rules links it", async () => {
    const decide = await card();
    const ok = await make();
    const draft = await make({ title: "Just a draft" }, false);
    expect((await decide({ style_rule_id: draft.id })).status).toBe(400);
    expect((await decide({ style_rule_id: 999999 })).status).toBe(400);
    expect((await decide({ style_rule_id: "x" })).status).toBe(400);
    expect((await decide({ style_rule_id: ok.id })).status).toBe(200);
    expect((await env.DB.prepare("SELECT style_rule_id AS s FROM reviews ORDER BY id DESC LIMIT 1").first<{ s: number }>())!.s).toBe(ok.id);
    clearRulesCache();
    const page = await text("/rules");
    expect(page).toContain(`Laigelhdan: <a href="/laigelhdan/${ok.slug}"`);
    // A rule that is later withdrawn drops out of /rules.
    await api(`/${ok.id}/withdraw`, {});
    forgetStyleCache(); clearRulesCache();
    expect(await text("/rules")).not.toContain("Laigelhdan: <a");
  });

  it("an untagged correction still works", async () => {
    expect((await (await card())({})).status).toBe(200);
  });
});

describe("Ask an Elder from a rule", () => {
  it("is for reviewers only and opens a question under the reviewer's own account", async () => {
    const r = await make();
    const body = JSON.stringify({ text: "Is it tui or tuy?" });
    expect((await call(`/review/api/style/${r.id}/ask`, { method: "POST", body })).status).toBe(401);
    expect((await api(`/${r.id}/ask`, { text: "Is it tui or tuy?" })).status).toBe(400); // no site account with this email yet
    const w = await makeAccount({ name: "Rev Person", email: REV });
    expect((await api(`/${r.id}/ask`, { text: "no" })).status).toBe(400);
    const res = await api(`/${r.id}/ask`, { text: "Is it tui or tuy?" });
    expect(res.status).toBe(200);
    const q = await env.DB.prepare("SELECT writer_id, text, status, reviewed_by FROM elder_questions WHERE id = ?1").bind((await res.json<{ id: number }>()).id).first();
    expect(q).toEqual({ writer_id: w.id, text: "Is it tui or tuy?", status: "open", reviewed_by: REV });
    expect((await api("/99999/ask", { text: "Is it tui or tuy?" })).status).toBe(404);
  });
});
