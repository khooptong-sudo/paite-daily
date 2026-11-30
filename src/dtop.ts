/** The site's top bar on wide screens (1024px and up). Phones never see it: style.css hides `.dtop`
    and only /desktop.css, loaded with media="(min-width: 1024px)", shows it. public/index.html carries
    the same markup for "today" (test/dtop.test.ts keeps the two identical). theme.js adds the theme
    switch into `.dtop-tools`. */
export type DtopPage = "today" | "proverbs" | "wiki" | "writings" | "books" | "chat" | "listen" | "";

const LINKS: [DtopPage, string, string][] = [
  ["today", "/", "Today"],
  ["proverbs", "/proverbs", "Pau Upa"],
  ["wiki", "/wiki", "Paite Wiki"],
  ["writings", "/writings", "Laikung Pa'n"],
  ["books", "/books", "Laibu"],
  ["chat", "/#chat", "Zozam AI"],
  ["listen", "/listen", "Aw"],
];

export function dtop(on: DtopPage): string {
  const nav = LINKS.map(([k, href, label]) => `<a href="${href}"${k === on ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<header class="dtop"><div class="dtop-in"><a class="dtop-mark" href="/">Paite Daily</a><nav class="dtop-nav" aria-label="Main">${nav}</nav><form class="dtop-find" action="/glossary" method="get" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" name="q" placeholder="Search the word list" aria-label="Search the Paite word list" autocomplete="off"></form><div class="dtop-tools"></div><a class="dtop-cta" href="/write/">Write</a></div></header>`;
}
