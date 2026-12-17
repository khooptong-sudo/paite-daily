import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps } from "./helpers";
import { forgetStyleCache, renderBody } from "../src/laigelhdan";

const REV = "rev@example.org";
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });
const api = (path: string, body?: unknown, email = REV) => call(`/review/api/style${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev(email));
const text = async (path: string) => (await call(path)).text();
const base = { title: "LOU, KEI leh DAH", body: "Lou a *hoih*.\nHi.\n\nNext.", author: "Pa Test", source: "LAIGELHDAN (GRAMMAR) WhatsApp group", source_date: "2026-12-02" };
const ok = { consent: "given", consent_note: "Agreed in the group on 3 December 2026" };
async function make(extra: Record<string, unknown> = {}) {
  const r = await api("", { ...base, ...extra });
  expect(r.status).toBe(200);
  return r.json<{ id: number; slug: string }>();
}
const everywhere = async (needle: string) => [await text("/laigelhdan"), await text("/laigelhdan.json"), await text("/sitemap-pages.xml")].map((t) => t.includes(needle));

beforeEach(async () => {
  await env.DB.batch(["style_rule_edits", "style_examples", "style_rules"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  forgetStyleCache();
});

describe("what is public", () => {
  it("hides draft, approved-without-consent, refused and withdrawn rules everywhere", async () => {
    const draft = await make({ title: "Draft rule", ...ok });
    const pend = await make({ title: "Pending rule" });
    const refused = await make({ title: "Refused rule", ...ok });
    await env.DB.batch([
      env.DB.prepare("UPDATE style_rules SET status = 'approved', reviewed_at = 1 WHERE id = ?1").bind(pend.id),
      env.DB.prepare("UPDATE style_rules SET status = 'approved', reviewed_at = 1, consent = 'refused' WHERE id = ?1").bind(refused.id),
    ]);
    forgetStyleCache();
    for (const s of [draft.slug, pend.slug, refused.slug]) {
      expect(await everywhere(s)).toEqual([false, false, false]);
      expect((await call(`/laigelhdan/${s}`)).status).toBe(404);
    }
    expect(await text("/laigelhdan")).toContain("The first rules are on their way.");
    expect(JSON.parse(await text("/laigelhdan.json"))).toEqual({ licence: "CC BY 4.0", rules: [] });
  });

  it("approve needs consent given and a note; then it shows on page, json and sitemap", async () => {
    const r = await make({ examples: [{ right: "Lou", wrong: "Lo", note: "n" }], title_en: "LOU, KEI and DAH", summary_en: "Use LOU. More here." });
    expect((await api(`/${r.id}/approve`, {})).status).toBe(400);
    expect((await api(`/${r.id}`, { consent: "given" })).status).toBe(200);
    const no = await api(`/${r.id}/approve`, {});
    expect(no.status).toBe(400);
    expect((await no.json<{ message: string }>()).message).toBe("Mark the author's consent first");
    expect((await api(`/${r.id}`, ok)).status).toBe(200);
    expect((await api(`/${r.id}/approve`, {})).status).toBe(200);
    expect(await everywhere(r.slug)).toEqual([true, true, true]);
    const page = await text(`/laigelhdan/${r.slug}`);
    expect(page).toContain("By Pa Test · LAIGELHDAN (GRAMMAR) WhatsApp group · 2 December 2026");
    expect(page).toContain("Shared under CC BY 4.0.");
    expect(page).toContain("<th scope=\"col\">Not right</th>");
    expect(page).toContain("In English");
    expect(await text("/laigelhdan")).toContain("Use LOU.");
    expect(JSON.parse(await text("/laigelhdan.json")).rules[0].examples).toEqual([{ right: "Lou", wrong: "Lo", note: "n" }]);
  });

  it("withdraw hides, restore shows again, refused consent withdraws", async () => {
    const r = await make(ok);
    await api(`/${r.id}/approve`, {});
    expect((await api(`/${r.id}/withdraw`, { reason: "author asked" })).status).toBe(200);
    expect((await everywhere(r.slug))[0]).toBe(false);
    expect((await api(`/${r.id}/restore`, {})).status).toBe(200);
    expect((await everywhere(r.slug))[0]).toBe(true);
    expect((await api(`/${r.id}`, { consent: "refused" })).status).toBe(200);
    expect(await everywhere(r.slug)).toEqual([false, false, false]);
    expect((await api(`/${r.id}/restore`, {})).status).toBe(400);
    const list = (await (await api("")).json<{ rules: { status: string; notes: string }[] }>()).rules;
    expect(list[0].status).toBe("withdrawn");
  });
});

describe("rendering and edits", () => {
  it("renders bold and breaks and escapes html and quotes", async () => {
    expect(renderBody("a *b*\nc _d_\n\ne")).toBe("<p>a <strong>b</strong><br>c <em>d</em></p><p>e</p>");
    const r = await make({ ...ok, body: `<script>alert("x")</script> 'q'` });
    await api(`/${r.id}/approve`, {});
    const page = await text(`/laigelhdan/${r.slug}`);
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;q&#39;");
  });

  it("editing an approved rule logs the old value and the page shows the new text", async () => {
    const r = await make(ok);
    await api(`/${r.id}/approve`, {});
    expect(await text(`/laigelhdan/${r.slug}`)).toContain("Lou a");
    expect((await api(`/${r.id}`, { body: "Brand new words" })).status).toBe(200);
    const page = await text(`/laigelhdan/${r.slug}`);
    expect(page).toContain("Brand new words");
    expect(page).not.toContain("Lou a");
    const edits = (await env.DB.prepare("SELECT field, old FROM style_rule_edits WHERE rule_id = ?1").bind(r.id).all<{ field: string; old: string }>()).results;
    expect(edits).toEqual([{ field: "body", old: base.body }]);
  });

  it("makes unique slugs of a-z0-9- only", async () => {
    const a = await make({ title: "Ka, Na & I? Ngaihtuah!" }), b = await make({ title: "Ka, Na & I? Ngaihtuah!" }), c = await make({ title: "???" });
    expect(a.slug).toBe("ka-na-i-ngaihtuah");
    expect(b.slug).toBe("ka-na-i-ngaihtuah-2");
    expect(c.slug).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("reviewer api access", () => {
  it("401 signed out, 403 cross-site, refused for a non-reviewer", async () => {
    expect((await call("/review/api/style")).status).toBe(401);
    expect((await call("/review/api/style", { method: "POST", headers: { Origin: "https://evil.example" }, body: JSON.stringify(base) }, rev())).status).toBe(403);
    expect((await api("", undefined, "nobody@example.org")).status).toBe(403);
  });
});
