import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { handleWikiApi } from "../src/kbapi";
import { NOW } from "./helpers";

const WHO = { email: "rev@example.org", owner: false };
const api = (method: string, sub: string, b: Record<string, unknown> = {}) => handleWikiApi(env, method, sub, new URLSearchParams(), b, WHO, NOW)!;
const answer = { status: "answer", parts: [{ type: "text", text: "Sharing brings strength." }], sources: [{ chunk: 1, title: "A Book", url: null, locator: null, kind: "book" }], seeAlso: [], askId: null, cached: false };

async function cache(qKey = "what brings strength") {
  await env.WIKI.prepare("DELETE FROM kb_ask_cache").run();
  await env.WIKI.prepare("DELETE FROM kb_ai_reviews").run();
  await env.WIKI.prepare("INSERT INTO kb_ask_cache (q_key, answer, cited, at) VALUES (?1, ?2, '[]', ?3)").bind(qKey, JSON.stringify(answer), NOW).run();
  await env.WIKI.prepare("INSERT INTO kb_asks (q, q_key, via, status, at) VALUES ('What brings strength?', ?1, 'public', 'answer', ?2)").bind(qKey, NOW).run();
}

describe("AI-written review list", () => {
  it("lists a cached answer as waiting", async () => {
    await cache();
    const d = await (await api("GET", "/ai-written")).json() as any;
    expect(d.waiting).toBe(1);
    expect(d.items[0]).toMatchObject({ kind: "ask", ref: "what brings strength", question: "What brings strength?", answer: "Sharing brings strength.", sources: [{ title: "A Book", id: 1 }], review: null });
  });
  it("approving records the check and keeps the answer", async () => {
    await cache();
    expect((await api("POST", "/ai-written/review", { kind: "ask", ref: "what brings strength", status: "approved" })).status).toBe(200);
    const d = await (await api("GET", "/ai-written")).json() as any;
    expect(d.waiting).toBe(0);
    expect(d.items[0].review).toMatchObject({ status: "approved" });
    expect(await env.WIKI.prepare("SELECT 1 FROM kb_ask_cache").first()).not.toBeNull();
  });
  it("rejecting deletes the cached answer", async () => {
    await cache();
    expect((await api("POST", "/ai-written/review", { kind: "ask", ref: "what brings strength", status: "rejected" })).status).toBe(200);
    expect(await env.WIKI.prepare("SELECT 1 FROM kb_ask_cache").first()).toBeNull();
    expect((await env.WIKI.prepare("SELECT status FROM kb_ai_reviews").first<{ status: string }>())!.status).toBe("rejected");
  });
  it("refuses a bad status", async () => {
    expect((await api("POST", "/ai-written/review", { kind: "ask", ref: "x", status: "maybe" })).status).toBe(400);
  });
});
