import { describe, expect, it } from "vitest";
import { call, fakeDeps } from "./helpers";

const A = "rev@example.org";
const B = "owner@example.org";
const rev = (path: string, body?: unknown, email = A) =>
  call(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, fakeDeps({ verifyReviewer: async () => email }));
const P = "/review/api/wiki";
const save = (fields: unknown, id?: number, email = A) => rev(P + "/source-draft/save", { id, fields }, email);

describe("source drafts", () => {
  it("saves, updates, lists, gets and deletes", async () => {
    const r = await save({ title: "Half", kind: "book", text: "abc" });
    expect(r.status).toBe(200);
    const { id } = await r.json<{ id: number }>();
    expect((await save({ title: "Full", kind: "book", text: "abcdef" }, id)).status).toBe(200);
    const list = await (await rev(P + "/source-drafts")).json<{ drafts: any[] }>();
    expect(list.drafts).toHaveLength(1);
    expect(list.drafts[0]).toMatchObject({ id, title: "Full", kind: "book", chars: 6 });
    const got = await (await rev(P + "/source-draft?id=" + id)).json<{ draft: any }>();
    expect(got.draft.fields.text).toBe("abcdef");
    expect((await rev(P + "/source-draft/delete", { id })).status).toBe(200);
    expect((await rev(P + "/source-draft?id=" + id)).status).toBe(404);
  });
  it("is private to its owner", async () => {
    const { id } = await (await save({ title: "Mine" })).json<{ id: number }>();
    expect((await rev(P + "/source-draft?id=" + id, undefined, B)).status).toBe(404);
    expect((await save({ title: "Theirs" }, id, B)).status).toBe(404);
    expect((await rev(P + "/source-draft/delete", { id }, B)).status).toBe(404);
    expect((await (await rev(P + "/source-drafts", undefined, B)).json<{ drafts: any[] }>()).drafts).toHaveLength(0);
    expect((await rev(P + "/source-draft?id=" + id)).status).toBe(200);
  });
  it("adding the source with draftId removes the draft", async () => {
    const { id } = await (await save({ title: "T", text: "Some words here." })).json<{ id: number }>();
    const r = await rev(P + "/source", { kind: "book", rights: "open", title: "T", text: "Some words here.", draftId: id });
    expect(r.status).toBe(200);
    expect((await rev(P + "/source-draft?id=" + id)).status).toBe(404);
  });
  it("another reviewer's draftId is left alone", async () => {
    const { id } = await (await save({ title: "T" })).json<{ id: number }>();
    await rev(P + "/source", { kind: "book", rights: "open", title: "T2", draftId: id }, B);
    expect((await rev(P + "/source-draft?id=" + id)).status).toBe(200);
  });
  it("caps sizes and drafts per owner", async () => {
    expect((await save({ text: "x".repeat(2_000_001) })).status).toBe(400);
    expect((await save({ title: "x".repeat(301) })).status).toBe(400);
    expect((await save({ title: 5 })).status).toBe(400);
    expect((await save({ text: "x".repeat(2_000_000) })).status).toBe(200);
    for (let i = 1; i < 50; i++) expect((await save({ title: "d" + i })).status).toBe(200);
    const r = await save({ title: "one too many" });
    expect(r.status).toBe(409);
    expect((await r.json<{ error: string }>()).error).toBe("too_many_drafts");
  });
});
