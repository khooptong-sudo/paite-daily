import { describe, expect, it } from "vitest";
import { addSentences, call, fakeDeps, PHONE_A, PHONE_B, session } from "./helpers";

const rev = (path: string, body?: unknown) =>
  call(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, fakeDeps({ verifyReviewer: async () => "rev@example.org" }));
const send = async (phone: string, id: number, paite: string) =>
  call("/api/answer", { method: "POST", session: await session(phone), body: JSON.stringify({ sentenceId: id, paite, register: "both" }) });
const mine = async (phone: string) => (await call("/api/mine", { session: await session(phone) })).json<{ items: any[]; totals: any }>();

describe("/api/mine", () => {
  it("401 without a session", async () => {
    expect((await call("/api/mine")).status).toBe(401);
  });

  it("waiting, then corrected, and totals", async () => {
    const [id, id2] = await addSentences("I am well.", "Go home now.");
    await send(PHONE_A, id, "A one");
    await send(PHONE_B, id, "B one");
    await send(PHONE_A, id2, "A two");
    expect((await mine(PHONE_A)).totals).toEqual({ sent: 2, waiting: 2, accepted: 0, corrected: 0 });
    const card = await (await rev("/review/api/next")).json<{ answers: { id: number }[] }>();
    const ids = card.answers.map((a) => a.id);
    expect((await rev("/review/api/decide", { sentenceId: id, answerIds: ids, decision: "accept", answerId: ids[0], finalPaite: "Fixed", note: "spelling" })).status).toBe(200);
    const a = await mine(PHONE_A), b = await mine(PHONE_B);
    expect([...a.items, ...b.items].map((x) => x.state).sort()).toEqual(["corrected", "corrected", "waiting"]);
    expect(a.totals).toMatchObject({ sent: 2, waiting: 1, corrected: 1 });
    expect([...a.items, ...b.items].find((x) => x.state === "corrected")).toMatchObject({ corrected: "Fixed", note: "spelling" });
    expect(a.items[0].id).toBeGreaterThan(a.items[1].id);
    expect(JSON.stringify(a)).not.toContain("B one");
  });

  it("a Paite-to-English answer still reads English small, Paite large", async () => {
    const [id] = await addSentences("unused");
    const { env } = await import("cloudflare:test");
    await env.DB.prepare("UPDATE sentences SET direction = 'pai2en', paite_prompt = 'Tuipiau a tai nuam kasa' WHERE id = ?1").bind(id).run();
    await send(PHONE_A, id, "I like running on the beach.");
    expect((await mine(PHONE_A)).items[0]).toMatchObject({ english: "I like running on the beach.", yours: "Tuipiau a tai nuam kasa" });
  });
});

describe("/write/api/phone", () => {
  const PW = "correct horse battery";
  const post = (path: string, body: unknown, o: { cookie?: string; session?: string } = {}) =>
    call(path, { method: "POST", session: o.session, headers: { "CF-Connecting-IP": "1.1.1.1", ...(o.cookie ? { Cookie: o.cookie } : {}) }, body: JSON.stringify(body) });
  const signup = async () => (await post("/write/api/signup", { email: "ada@example.org", name: "Ada Writer", password: PW, turnstileToken: "t" })).headers.get("Set-Cookie")!.split(";")[0];

  it("401 signed out; 403 for a session of another phone", async () => {
    expect((await call("/write/api/phone")).status).toBe(401);
    const cookie = await signup();
    expect((await post("/write/api/phone", { phoneId: PHONE_A }, { cookie, session: await session(PHONE_B) })).status).toBe(403);
    expect((await post("/write/api/phone", { phoneId: PHONE_A }, { cookie })).status).toBe(403);
  });

  it("links a phone; the first one stays the account's phone", async () => {
    const cookie = await signup();
    const get = async () => (await call("/write/api/phone", { headers: { Cookie: cookie } })).json();
    expect(await get()).toEqual({ phoneId: null });
    expect(await (await post("/write/api/phone", { phoneId: PHONE_A }, { cookie, session: await session(PHONE_A) })).json()).toEqual({ ok: true, phoneId: PHONE_A });
    expect(await (await post("/write/api/phone", { phoneId: PHONE_B }, { cookie, session: await session(PHONE_B) })).json()).toEqual({ ok: true, phoneId: PHONE_A });
    expect(await get()).toEqual({ phoneId: PHONE_A });
  });
});
