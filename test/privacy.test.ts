import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hideContacts } from "../src/privacy";
import { loadCollections, renderCollections } from "../src/collections";

describe("hideContacts", () => {
  it("hides phone numbers and emails", () => {
    for (const p of ["9876543210", "98765 43210", "+91 98765 43210", "+91-98765-43210", "098765 43210", "0385-2443210", "(0385) 244 3210"])
      expect(hideContacts(`call ${p} now`), p).toBe("call [number hidden] now");
    for (const e of ["name@rediffmail.com", "a.b+c@gmail.co.in"]) expect(hideContacts(`mail ${e}.`), e).toBe("mail [email hidden].");
  });
  it("keeps everything else", () => {
    for (const k of ["1952", "page 12", "12.05.2019", "2008-09", "12345.67 1234.56 1234.56", "Rs. 99999.99 Lakhs", "ISBN 93-5267-123-4", "ISBN: 9789352671234",
      "theconcierge@lamkalabs.com", "(@Hangnem)", "mihing 12345 khong", "1234567", "1234567890123"]) expect(hideContacts(k), k).toBe(k);
  });
  it("masks collection passages and leaves stored text alone", async () => {
    await env.WIKI.prepare("DELETE FROM kb_chunks").run();
    await env.WIKI.prepare("DELETE FROM kb_sources").run();
    const s = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, language, rights, rights_note, exportable, trust, status, r2_key, added_by, created_at, updated_at) VALUES ('article', 'T', 'pck', 'open', 'n', 1, 2, 'approved', 'raw/x.pdf', 'o@example.org', 1, 1) RETURNING id").first<{ id: number }>();
    await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, text, sha256) VALUES (?1, 0, 'ring 9876543210 or a@gmail.com', 'x')").bind(s!.id).run();
    const f = renderCollections(await loadCollections(env)).find((x) => x.path === "wiki/passages.jsonl")!;
    expect(JSON.parse(f.content.trim()).text).toBe("ring [number hidden] or [email hidden]");
    expect((await env.WIKI.prepare("SELECT text FROM kb_chunks WHERE source_id = ?1").bind(s!.id).first<{ text: string }>())!.text).toContain("9876543210");
  });
});

describe("hideContacts: prefixes", () => {
  it("hides mobiles written with 00, 0091 or 091 in front", () => {
    for (const s of ["0098765 43210", "009876543210", "0091 98765 43210", "091-98765-43210"]) expect(hideContacts(s)).toBe("[number hidden]");
  });
  it("keeps 00 numbers that are not mobiles", () => expect(hideContacts("001234567890")).toBe("001234567890"));
});
