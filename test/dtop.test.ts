import { describe, expect, it } from "vitest";
import index from "../public/index.html?raw";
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
});
