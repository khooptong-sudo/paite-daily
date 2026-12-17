/** The site's top bar. On wide screens (1024px and up, /desktop.css) it shows the sections, the
    links Submit a Book and Write for Paite Wiki. On phones (style.css) it is a slim bar with the
    wordmark and a Menu button that opens `.dtop-sheet`, the list of every section (theme.js opens and
    closes it). public/index.html carries the same markup for "today" (test/dtop.test.ts keeps the two
    identical); 404.html and 500.html carry it with nothing current. */
export type DtopPage = "today" | "proverbs" | "wiki" | "writings" | "books" | "chat" | "listen" | "dictionary" | "learn" | "la" | "say" | "read" | "elder" | "interview" | "try" | "newwords" | "groups" | "events" | "teach" | "";

const LINKS: [DtopPage, string, string][] = [
  ["today", "/", "Today"],
  ["learn", "/learn", "Learn"],
  ["dictionary", "/dictionary", "Dictionary"],
  ["writings", "/writings", "Laikung Pa'n"],
  ["books", "/books", "Laibu"],
];
/** Under "More" on wide screens: [page, href, label, one line]. Submit a Book and Write for Paite Wiki
    sit in the bar from 1200px; below that they show here instead (.dtop-narrow, desktop.css). */
const NARROW = ["/books/submit", "/write/"];
const MORE: [DtopPage | "x", string, string, string][] = [
  ["proverbs", "/proverbs", "Pau Upa", "Proverbs and idioms"],
  ["la", "/la", "La Lehkhiak", "Song translations"],
  ["wiki", "/wiki", "Paite Wiki", "Paite life and history"],
  ["chat", "/#chat", "Zozam AI", "Chat in Paite and English"],
  ["say", "/say", "How do I say this?", "Type English, see checked Paite"],
  ["try", "/try", "Mistakes welcome", "Try a sentence, get it corrected"],
  ["read", "/read", "Read Paite", "Stories and poems by level"],
  ["elder", "/elder", "Ask an Elder", "Ask a question, hear a Paite voice"],
  ["newwords", "/new-words", "New words", "Paite words for new things"],
  ["groups", "/groups", "Groups", "Families and classes helping Paite"],
  ["events", "/events", "Events", "Community pushes with a shared goal"],
  ["teach", "/teach", "Teaching packs", "Free pages to print for classes"],
  ["listen", "/listen", "Aw", "Hear Paite read aloud"],
  ["x", "/same-opposite", "Same & Opposite", "Words that match or contrast"],
  ["x", "/laigelhdan", "Laigelhdan", "Spelling and style rules"],
  ["x", "/contributors", "Panlate", "The people behind Paite Daily"],
  ["x", "/books/submit", "Submit a Book", "Share your book on Laibu"],
  ["x", "/write/", "Write for Paite Wiki", "Articles, poems and notes"],
  ["x", "/paite-daily.apk", "Get the Android app", "Download the app (APK file)"],
];
const NEW: DtopPage[] = ["books", "learn"];
/** Marked New inside the More menu and the phone menu. */
const NEW_MENU: DtopPage[] = ["say", "try", "read", "elder", "newwords", "groups", "events", "teach"];
const badge = (k: DtopPage | "x") => (NEW_MENU.includes(k as DtopPage) ? '<span class="dtop-new">New</span>' : "");

/** The phone menu: Today, then every section under four small headings; Paite name first and the English under it. */
type Item = [DtopPage | "x", string, string, string];
const TODAY: Item = ["today", "/", "Today", "Today's sentences"];
const SHEET: [string, Item[]][] = [
  ["Look up", [
    ["dictionary", "/dictionary", "Dictionary", "Paite–English, both ways"],
    ["proverbs", "/proverbs", "Paunakte leh Pau Upa / Pau Kulmut", "Proverbs & Idioms"],
    ["x", "/glossary", "Paite Kammal Kaihkhawm", "Paite Word List"],
    ["x", "/same-opposite", "Same & Opposite", "Words that mean the same, or the opposite"],
    ["x", "/laigelhdan", "Laigelhdan", "Spelling and style rules"],
    ["wiki", "/wiki", "Paite Wiki", "Ask about Paite life and history"],
  ]],
  ["Learn", [
    ["learn", "/learn", "Learn", "3 minutes of Paite a day"],
    ["say", "/say", "How do I say this?", "Type English, see checked Paite"],
    ["try", "/try", "Mistakes welcome", "Try a sentence, get it corrected"],
    ["read", "/read", "Read Paite", "Stories and poems by level"],
    ["teach", "/teach", "Teaching packs", "Free pages to print for classes"],
    ["chat", "/#chat", "Zozam AI", "Chat in Paite and English"],
  ]],
  ["Listen and read", [
    ["writings", "/writings", "Laikung Pa'n", "Articles, poems and notes"],
    ["books", "/books", "Laibu", "Books to read online"],
    ["la", "/la", "La Lehkhiak", "Song translations"],
    ["listen", "/listen", "Aw", "Hear Paite read aloud"],
    ["elder", "/elder", "Ask an Elder", "Ask a question, hear a Paite voice"],
  ]],
  ["Take part", [
    ["newwords", "/new-words", "New words", "Paite words for new things"],
    ["groups", "/groups", "Groups", "Families and classes helping Paite"],
    ["events", "/events", "Events", "Community pushes with a shared goal"],
    ["x", "/contributors", "Panlate", "Contributors"],
    ["x", "/books/submit", "Submit a Book", "Share your book on Laibu"],
    ["x", "/write/", "Write for Paite Wiki", "Articles, poems and notes"],
    ["x", "/paite-daily.apk", "Get the Android app", "Download the app (APK file)"],
  ]],
];

export function dtop(on: DtopPage): string {
  const inMore = MORE.some(([k]) => on && k === on);
  const more = MORE.map(([k, href, label, sub]) => `<a href="${href}"${href.endsWith(".apk") ? ' class="dtop-app" download' : NARROW.includes(href) ? ' class="dtop-narrow"' : ""}${on && k === on ? ' aria-current="page"' : ""}><b>${label}${badge(k)}</b><small>${sub}</small></a>`).join("");
  const nav = LINKS.map(([k, href, label]) => `<a href="${href}"${k === on ? ' aria-current="page"' : ""}>${label}${NEW.includes(k) ? '<span class="dtop-new">New</span>' : ""}</a>`).join("")
    + `<details class="dtop-more"><summary${inMore ? ' aria-current="true"' : ""}>More</summary><div class="dtop-pop">${more}</div></details>`;
  const item = ([k, href, label, sub]: Item) => `<a href="${href}"${href.endsWith(".apk") ? " download" : ""}${on && k === on ? ' aria-current="page"' : ""}><b>${label}${badge(k)}</b><small>${sub}</small></a>`;
  const sheet = item(TODAY) + SHEET.map(([h, items]) => `<div class="dtop-grp"><h2 class="dtop-hd">${h}</h2>${items.map(item).join("")}</div>`).join("");
  return `<header class="dtop"><div class="dtop-in"><a class="dtop-mark" href="/">Paite Daily</a><nav class="dtop-nav" aria-label="Main">${nav}</nav><div class="dtop-tools"><a class="dtop-link" href="/books/submit">Submit a Book</a><a class="dtop-link" href="/write/">Write for Paite Wiki</a></div><a class="dtop-cta" href="/signin">Sign in</a><button type="button" class="dtop-menu" aria-expanded="false" aria-controls="dtop-sheet"><span aria-hidden="true"></span>Menu</button></div><nav class="dtop-sheet" id="dtop-sheet" aria-label="All sections" hidden>${sheet}</nav></header>`;
}
