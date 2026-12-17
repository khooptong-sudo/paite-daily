import { describe, expect, it } from "vitest";
import index from "../public/index.html?raw";
import zozam from "../public/home-zozam.js?raw";
import { dtop } from "../src/dtop";

describe("wide-screen top bar", () => {
  it("the front page carries the same top bar the server writes", () => {
    expect(index).toContain(dtop("today"));
  });
  it("phones never load the desktop layer", () => {
    expect(index).toContain('<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">');
  });
  it("marks only the current section", () => {
    const html = dtop("writings");
    expect(/<nav class="dtop-nav"[^]*?<\/nav>/.exec(html)![0].match(/aria-current/g)).toHaveLength(1);
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(html)![0].match(/aria-current/g)).toHaveLength(1);
    expect(html).toContain('<a href="/writings" aria-current="page">');
  });
  it("the phone menu keeps every old link, grouped under four headings", () => {
    const old = ["/", "/learn", "/dictionary", "/say", "/try", "/read", "/elder", "/new-words", "/groups", "/events", "/teach", "/books", "/writings", "/la", "/contributors", "/wiki", "/#chat", "/proverbs", "/same-opposite", "/glossary", "/listen", "/books/submit", "/write/"];
    const sheet = /<nav class="dtop-sheet"[^]*?<\/nav>/.exec(dtop(""))![0];
    for (const h of old) expect(sheet, h).toContain(`<a href="${h}"`);
    expect(sheet).toContain('<a href="/laigelhdan"');
    expect(sheet).toContain('<a href="/paite-daily.apk" download');
    expect([...sheet.matchAll(/class="dtop-hd">([^<]*)</g)].map((m) => m[1])).toEqual(["Look up", "Learn", "Listen and read", "Take part"]);
    expect(sheet.match(/dtop-new/g)).toHaveLength(8);
  });
  it("every static page carries the menu the server writes", () => {
    const pages = import.meta.glob(["../public/404.html", "../public/500.html", "../public/privacy.html", "../public/signin.html", "../public/account/delete.html"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(pages)).toHaveLength(5);
    for (const [f, html] of Object.entries(pages)) expect(html, f).toContain(dtop(""));
  });
  it("the front page has a GET search form to /dictionary, and chat loads on demand", () => {
    expect(index).toMatch(/<form class="dict home-search"[^>]*action="\/dictionary" method="get"/);
    expect(index).toMatch(/<form class="dict home-search"[^]*?<input type="search" name="q"[^]*?placeholder="Search Paite or English"[^]*?<button type="submit" class="home-go" aria-label="Search">/);
    expect(index.indexOf('class="dict home-search"')).toBeLessThan(index.indexOf('id="goal"'));
    expect(index).not.toContain('<script src="/chat.js" defer>');
    expect(zozam).toContain('"/askcard.js", "/chat.js"');
  });
});
