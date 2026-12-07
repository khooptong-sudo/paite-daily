import { expect, it } from "vitest";
import app from "../public/app.js?raw";
import strings from "../public/strings.js?raw";
import dict from "../public/dict.js?raw";
import { renderProverbs } from "../src/proverbs";
import { renderSameOpposite } from "../src/sameopposite";

// public/app.js is an IIFE over the DOM, so its ask-name block is cut out and run against small stand-ins.
const block = app.replace(/\r\n/g, "\n").split("// ask-name:start\n")[1].split("  // ask-name:end")[0];
const STRINGS = { thankYou: { pai: "Kipak", en: "Thank you" } };
function setup(saved: string | null) {
  const store: Record<string, unknown> = saved === null ? {} : { name: saved };
  const el = (): any => ({ hidden: true, textContent: "", value: "", parentElement: null, scrollIntoView() {}, focus() {} });
  const els: Record<string, any> = { "ask-name": el(), "ask-form": el(), "name-thanks": el(), "thanks-line": el(), name: el() };
  const run = new Function("$", "store", "S", `${block}; return { askName, changeName };`);
  const api = run((id: string) => els[id], { get: (k: string, d: unknown) => (k in store ? store[k] : d), set: (k: string, v: unknown) => { store[k] = v; } }, STRINGS);
  return { els, store, ...api };
}

it("no saved name: every submission shows the ask card again, 'Not now' sets nothing", () => {
  const t = setup(null);
  for (let i = 0; i < 3; i++) {
    t.els["ask-name"].hidden = true; // "Not now" just hides the card
    t.askName(null);
    expect(t.els["ask-name"].hidden).toBe(false);
    expect(t.els["ask-form"].hidden).toBe(false);
    expect(t.els["name-thanks"].hidden).toBe(true);
  }
  expect(t.store).toEqual({});
  expect(app).not.toContain("noName");
  expect(app).not.toContain("noThanks");
});

it("saved name: a thank-you line replaces the card, and Change opens it filled in", () => {
  const t = setup("<b>Ann</b>");
  t.askName(null);
  expect(t.els["ask-form"].hidden).toBe(true);
  expect(t.els["name-thanks"].hidden).toBe(false);
  expect(t.els["thanks-line"].textContent).toBe("Kipak, <b>Ann</b>. Thank you, <b>Ann</b>."); // set through textContent, never as HTML
  t.changeName();
  expect(t.els.name.value).toBe("<b>Ann</b>");
  expect(t.els["ask-form"].hidden).toBe(false);
  expect(t.els["name-thanks"].hidden).toBe(true);
});

it("strings and the proverbs / same-opposite / dictionary copies carry the new wording and no permanent opt-out", () => {
  for (const k of ["notNow", "thankYou", "changeName"]) expect(strings).toContain(`${k}: {`);
  expect(strings).not.toContain("noThanks");
  const pv = renderProverbs([], "k"), so = renderSameOpposite({ pairs: [], shared: [], ids: new Map() } as any, "k");
  for (const page of [pv, so]) {
    expect(page).not.toContain("noName");
    expect(page).not.toContain("No Thanks");
    expect(page).toContain('id="name-thanks"');
    expect(page).toContain('id="change-name"');
    expect(page).toContain('textContent=(a.pai');
  }
  expect(pv).toContain("body.name=who");
  expect(dict).not.toContain("noName");
  expect((dict.match(/dictAsk\(/g) ?? []).length).toBe(3); // fix, add-word, word recording
});
