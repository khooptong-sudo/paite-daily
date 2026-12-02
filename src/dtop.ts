/** The site's top bar. On wide screens (1024px and up, /desktop.css) it shows the sections, the
    word-list search and Write. On phones (style.css) it is a slim bar with the
    wordmark and a Menu button that opens `.dtop-sheet`, the list of every section (theme.js opens and
    closes it). public/index.html carries the same markup for "today" (test/dtop.test.ts keeps the two
    identical); 404.html and 500.html carry it with nothing current. */
export type DtopPage = "today" | "proverbs" | "wiki" | "writings" | "books" | "chat" | "listen" | "dictionary" | "";

const LINKS: [DtopPage, string, string][] = [
  ["today", "/", "Today"],
  ["dictionary", "/dictionary", "Dictionary"],
  ["proverbs", "/proverbs", "Pau Upa"],
  ["wiki", "/wiki", "Paite Wiki"],
  ["writings", "/writings", "Laikung Pa'n"],
  ["books", "/books", "Laibu"],
  ["chat", "/#chat", "Zozam AI"],
  ["listen", "/listen", "Aw"],
];

/** The phone menu: every section, Paite name first and the English under it. */
const SHEET: [DtopPage | "x", string, string, string][] = [
  ["today", "/", "Today", "Today's sentences"],
  ["dictionary", "/dictionary", "Dictionary", "Paite–English, both ways"],
  ["books", "/books", "Laibu", "Books to read online"],
  ["writings", "/writings", "Laikung Pa'n", "Articles, poems and notes"],
  ["x", "/contributors", "Panlate", "Contributors"],
  ["wiki", "/wiki", "Paite Wiki", "Ask about Paite life and history"],
  ["chat", "/#chat", "Zozam AI", "Chat in Paite and English"],
  ["proverbs", "/proverbs", "Paunakte leh Pau Upa / Pau Kulmut", "Proverbs & Idioms"],
  ["x", "/same-opposite", "Same & Opposite", "Words that mean the same, or the opposite"],
  ["x", "/glossary", "Paite Kammal Kaihkhawm", "Paite Word List"],
  ["listen", "/listen", "Aw", "Hear Paite read aloud"],
  ["x", "/write/", "Write", "Write for Laikung Pa'n"],
];

export function dtop(on: DtopPage): string {
  const nav = LINKS.map(([k, href, label]) => `<a href="${href}"${k === on ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  const sheet = SHEET.map(([k, href, label, sub]) => `<a href="${href}"${on && k === on ? ' aria-current="page"' : ""}><b>${label}</b><small>${sub}</small></a>`).join("");
  return `<header class="dtop"><div class="dtop-in"><a class="dtop-mark" href="/">Paite Daily</a><nav class="dtop-nav" aria-label="Main">${nav}</nav><form class="dtop-find" action="/dictionary" method="get" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" name="q" placeholder="Search the dictionary" aria-label="Search the Paite–English dictionary" autocomplete="off"></form><div class="dtop-tools"></div><a class="dtop-cta" href="/write/">Write</a><button type="button" class="dtop-menu" aria-expanded="false" aria-controls="dtop-sheet"><span aria-hidden="true"></span>Menu</button></div><nav class="dtop-sheet" id="dtop-sheet" aria-label="All sections" hidden>${sheet}</nav></header>`;
}
