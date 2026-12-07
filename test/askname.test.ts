import { expect, it } from "vitest";
import app from "../public/app.js?raw";
import dict from "../public/dict.js?raw";
import { renderProverbs } from "../src/proverbs";
import { renderSameOpposite } from "../src/sameopposite";

// Plan 043: no page asks for a name any more. The account's name is the only one; after a send a thank-you line shows it.
// public/app.js is an IIFE over the DOM, so its thank-you block is cut out and run against small stand-ins.
const block = app.replace(/\r\n/g, "\n").split("// ask-name:start\n")[1].split("  // ask-name:end")[0];
const STRINGS = { thankYou: { pai: "Kipak", en: "Thank you" } };
function setup(account: { name: string } | null | undefined) {
  const el = (): any => ({ hidden: true, textContent: "", parentElement: null, scrollIntoView() {} });
  const els: Record<string, any> = { "ask-name": el(), "thanks-line": el() };
  const run = new Function("$", "S", "window", `${block}; return { askName };`);
  const api = run((id: string) => els[id], STRINGS, { pdAccount: account });
  return { els, ...api };
}

it("signed in: a thank-you line with the account name, set through textContent", () => {
  const t = setup({ name: "<b>Ann</b>" });
  t.askName(null);
  expect(t.els["ask-name"].hidden).toBe(false);
  expect(t.els["thanks-line"].textContent).toBe("Kipak, <b>Ann</b>. Thank you, <b>Ann</b>.");
});

it("signed out or unknown: nothing is shown and nothing is asked", () => {
  for (const a of [null, undefined]) {
    const t = setup(a);
    t.askName(null);
    expect(t.els["ask-name"].hidden).toBe(true);
  }
});

it("no page keeps the name box, the saved name or the /api/name call", () => {
  const pv = renderProverbs([], "k"), so = renderSameOpposite({ pairs: [], shared: [], ids: new Map() } as any, "k");
  for (const page of [pv, so]) {
    for (const gone of ['id="name"', 'id="save-name"', 'id="no-name"', 'id="change-name"', "pd:name", "/api/name", "body.name"]) expect(page).not.toContain(gone);
    expect(page).toContain('id="name-thanks"');
    expect(page).toContain("pdAccount");
    expect(page).toContain("pdGate");
  }
  for (const gone of ["pd:name", "/api/name", "dictName", 'id: "name"']) expect(dict).not.toContain(gone);
  expect(app).not.toContain('store.get("name"');
  expect(app).not.toContain("/api/name");
  expect((dict.match(/dictAsk\(/g) ?? []).length).toBe(3); // fix, add-word, word recording
});

it("app.js keeps a 401 answer queued and says what to do", () => {
  expect(app).toContain("Sign in to send your");
  expect(app).toContain("if (r.status === 401) break;");
});
