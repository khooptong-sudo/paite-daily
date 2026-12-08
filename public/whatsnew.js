// What's New, above the shawl on the front page. Each item shows for three days from its
// own date, newest first; the box folds open and shut, and the × closes it until a new
// item is added. Add new items at the top of NEWS.
(() => {
  const NEWS = [
    { id: "2026-12-08-say-voice", date: "2026-12-08", title: "Ask by voice", text: "On How do I say this? you can now speak your question instead of typing it. A reviewer writes it down, and the recording is then deleted.", href: "/say" },
    { id: "2026-12-08-read-extras", date: "2026-12-08", title: "Readers: quizzes and progress", text: "Readers now end with a short word quiz, and /read keeps track of the texts you have finished. Recordings with timed parts can be played along, the line being spoken highlighted.", href: "/read" },
    { id: "2026-12-08-teach", date: "2026-12-08", title: "Teaching Packs", text: "Free printable pages for schools, Sunday schools and families: word lists, flashcards, worksheets with answer keys, phrase sheets, readers and songs. Every Paite word was checked by a Paite speaker.", href: "/teach" },
    { id: "2026-12-08-certificates", date: "2026-12-08", title: "Certificates", text: "Reached a milestone? Issue a certificate for your checked sentences, words or recordings. Print it or save it as a PDF; anyone can check it is real.", href: "/certificates" },
    { id: "2026-12-08-events", date: "2026-12-08", title: "Events", text: "Community pushes with a shared goal. Christmas words week starts 18 December: translate and record Christmas sentences together.", href: "/events" },
    { id: "2026-12-08-boards", date: "2026-12-08", title: "Groups Helping Paite", text: "Your group now sees what it gave to Paite together: verified sentences, recordings and words. Leaders can show the group on the public wall.", href: "/groups" },
    { id: "2026-12-08-new-words", date: "2026-12-08", title: "Paite Words for New Things", text: "What should we call a phone charger or a selfie in Paite? Propose a word and vote for the best one. Reviewers add the favourite to the dictionary.", href: "/new-words" },
    { id: "2026-12-08-try", date: "2026-12-08", title: "Mistakes Welcome", text: "Try writing a sentence in Paite. A Paite speaker corrects it kindly and tells you why.", href: "/try" },
    { id: "2026-12-08-elder", date: "2026-12-08", title: "Ask an Elder", text: "Ask a question about Paite words, life or customs. A Paite speaker answers with a voice note. Speak Paite well? Help by answering.", href: "/elder" },
    { id: "2026-12-08-read", date: "2026-12-08", title: "Read Paite: Stories and Poems by Level", text: "Paite writing sorted from easy to harder. Tap any word to see what it means.", href: "/read" },
    { id: "2026-12-08-say", date: "2026-12-08", title: "How Do I Say This?", text: "Type a line in English and see the Paite that people have checked. Not there yet? Ask, and Paite speakers will translate it. Starter packs for birthdays, Christmas, church and more.", href: "/say" },
    { id: "2026-12-08-daily", date: "2026-12-08", title: "Today in Paite: Share a Picture", text: "A word, a saying and a sentence each day, ready to share on WhatsApp or Instagram as a picture.", href: "/daily" },
    { id: "2026-12-09-groups", date: "2026-12-08", title: "Learn Together in a Group", text: "Start a group for your family, class or fellowship, share the code, and reach a monthly lesson goal together. No scores and no ranking.", href: "/learn/group" },
    { id: "2026-12-08-learn-sync", date: "2026-12-08", title: "Your Streak on Every Phone", text: "Sign in and your Learn streak and level follow you to every phone. Lessons you did before signing in are kept.", href: "/learn" },
    { id: "2026-12-01-books", date: "2026-12-01", title: "Laibu: Paite Books to Read Online", text: "Books shared by their authors, on real paper-like pages that turn: two pages side by side on a computer, one page on a phone. The first is Tanglai Lumsuang (Rock of Ages).", href: "/books" },
    { id: "2026-11-30-desk", date: "2026-11-30", title: "A Writing Desk for Laikung Pa'n", text: "Writers and reviewers now write on formatted text, like a magazine desk: headings, links, footnotes, pull quotes, poem blocks, drop caps, tables and pictures with captions, plus word count, find and replace, full-screen writing and a preview as published. Press ? in the toolbar for the shortcuts.", href: "/write/" },
    { id: "2026-11-30-desktop", date: "2026-11-30", title: "A Wider Page on Computers", text: "On a computer, Paite Daily now opens as a full home page: a top bar for every section, today's sentence beside the goal, Laikung Pa'n set like a magazine, and a reading page with the writer beside the text. Phones look the same as before.", href: "/" },
    { id: "2026-11-30-writings", date: "2026-11-30", title: "Laikung Pa'n: Share Your Articles, Poems and Notes", text: "Laikung Pa'n means \"from the tip of the pen\". It is the site's new home for writing by the Paite community: poems (Lavui), articles (Laigelh/Thugelh), stories and notes. Create an account, write in Paite or English, and a reviewer will publish your piece. Readers can comment, and every piece joins the open Paite collection.", href: "/writings" },
    { id: "2026-11-30-chat", date: "2026-11-30", title: "Zozam AI: One Chat in Paite and English", text: "Paite Pau In and Tongdot | Tongsan are now one chat. Zozam AI answers from the site's collection only. Lines from the collection show ✓ Verified; lines the AI wrote itself say so. See a wrong line? Press Correct This, and a reviewer will check your fix. You can ask 5 questions a day." },
    { id: "2026-11-23-wiki", date: "2026-11-23", title: "Paite Wiki: Ask About Paite", text: "Ask a question about Paite words, sayings, culture or history in Tongdot | Tongsan, in the chat on the front page. Every answer quotes its sources, and reviewers check them. How It Works explains where the answers come from.", href: "/wiki/how" },
    { id: "2026-11-19-sameopp", date: "2026-11-19", title: "Same & Opposite", text: "Same & Opposite has its own page: every checked pair, words that share a meaning, and a box to suggest a new pair.", href: "/same-opposite" },
    { id: "2026-11-19-today", date: "2026-11-19", title: "Contributor of the Day", text: "Each day the front page thanks one person whose work was verified the day before. Only people who gave a name are shown.", href: "/contributors" },
    { id: "2026-11-19-relations", date: "2026-11-19", title: "Same, Opposite and Seen in Use", text: "The word list now shows words with the same or opposite meaning, and sentences where a word is used. You can suggest same and opposite words on the front page.", href: "/glossary" },
    { id: "2026-11-16-about", date: "2026-11-16", title: "About This Project, in Plainer Words", text: "The About page is rewritten in short, everyday sentences, and the long parts are now simple lists, so it is easier to read. The answer box also shows a hint in Paite, and the buttons line up neatly.", href: "/about" },
    { id: "2026-11-15-wordlist", date: "2026-11-15", title: "An Easier Word List", text: "The Paite Word List now shows one letter at a time, so there is far less to scroll. Each word appears once, with its meanings numbered underneath. Search looks across every letter.", href: "/glossary" },
    { id: "2026-11-15-thread", date: "2026-11-15", title: "A Pale Thread, While You Wait", text: "When you send an answer, a pale thread appears at the edge of the shawl. It is woven in for good once a reviewer checks it. The front page is also calmer on phones: the greeting sits on two even lines, and the What\u0027s New count is a quiet number instead of a bright badge." },
    { id: "2026-11-15-counting", date: "2026-11-15", title: "Counting Visits, Privately", text: "The site now counts where visitors come from and what they do, so we can see what helps Paite grow: no cookies, no IP addresses stored, and a code that changes every day, so nobody is followed. Links you share from the site carry a small tag, so we can see which ones were opened from WhatsApp. About This Project explains it in full.", href: "/about" },
    { id: "2026-11-15-boxes", date: "2026-11-15", title: "A Calmer Layout", text: "Each part of the page, your woven shawl included, now sits in its own quiet box, and every place you type has a clear border, so it is easy to see where one thing ends and the next begins." },
    { id: "2026-11-15-tongdot", date: "2026-11-15", title: "Tongdot | Tongsan, Coming Soon", text: "Reviewers are now testing a new mode in the chat: ask about Paite words, sayings, culture or history, and get an answer written only from our reviewed sources, with every Paite quote checked word for word. It opens to everyone once testing is done." },
    { id: "2026-11-15-zenodo", date: "2026-11-15", title: "Dataset Version 1.2.0", text: "Zenodo has a new citable version of the open dataset: 1,361 verified pairs, 62 voice recordings and 1,868 words.", href: "https://doi.org/10.5281/zenodo.24212533" },
    { id: "2026-11-13-own", date: "2026-11-13", title: "Every Line Checked by Someone Else", text: "When a reviewer sends a sentence, word, saying or recording, another reviewer now checks it, never the person who sent it." },
    { id: "2026-11-13-footer", date: "2026-11-13", title: "A Tidier Footer", text: "The silk colours now show on phones, and they run all the way to the bottom of the page. Buy us Coffee, Email and WhatsApp sit on one line, and About This Project is underlined in red." },
    { id: "2026-11-13-totop", date: "2026-11-13", title: "Back to the Top, Quietly", text: "Scroll down and a small arrow appears on the right. Its thin line fills as you read; tap it to go back to the top." },
    { id: "2026-11-13-wall", date: "2026-11-13", title: "Kipaklua Aw, with Thanks", text: "The name wall on Panlate has a new heading and lighter type, so every name reads easily.", href: "/contributors" },
    { id: "2026-11-13-fixes", date: "2026-11-13", title: "Small Fixes", text: "The page opens at the top with the greeting whole. Your Week has its Share button beside the title, and the English under some buttons can be read again." },
    { id: "2026-11-12-look", date: "2026-11-12", title: "A Whole New Look", text: "Ink on warm paper, with a moon switch for night. The shawl band now runs edge to edge, and every page has the same editorial style." },
    { id: "2026-11-12-greet", date: "2026-11-12", title: "Zingpha, Sunpha, Nitaklampha, Nitakpha", text: "The greeting at the top changes with the time of day on your phone." },
    { id: "2026-11-12-shawl", date: "2026-11-12", title: "One BA / Siamsin Puan, woven by all of us", text: "The goal is now a shawl we weave together: every verified sentence is one thread. Tap or hover to find a thread's number." },
    { id: "2026-11-12-mypuan", date: "2026-11-12", title: "Your Shawl Grows On", text: "At 50 threads your Nampuan Liangbat Gat is finished and the next goes on the loom: BA / Siamsin Puan, then Aksi Puan, the star shawl." },
    { id: "2026-11-12-wall", date: "2026-11-12", title: "The People Who Wove This", text: "Panlate now names everyone who has ever given Paite here, A to Z, even in a quiet week.", href: "/contributors" },
    { id: "2026-11-12-chat", date: "2026-11-12", title: "A Smarter Chat, Still Only Verified Paite", text: "Type a line in your own words: the chat now finds the verified sentence that means the same. Lines it cannot answer go to the community to translate, first." },
    { id: "2026-11-12-footer", date: "2026-11-12", title: "Buy Us Coffee", text: "A new footer, woven in silk colours. It helps cover the AI and server costs, so the data stays free for everyone." },
    { id: "2026-10-31-english", date: "2026-10-31", title: "Paite Sayings, in English", text: "Paite proverbs and idioms now ask for their English version. Open one on the Pau Upa page and give it in your own words." },
    { id: "2026-10-31-name", date: "2026-10-31", title: "Your Name, If You Want It", text: "After you contribute, we ask whether your name may go on the contributors list. The box now comes into view by itself, so you see it instead of missing it below the form." },
    { id: "2026-10-31-ask", date: "2026-10-31", title: "Asked After Every Contribution", text: "The name question now follows a sentence, a word, a meaning, a saying, an answer saved with no signal and a recording, and the Pau Upa page asks too. It stops once you give a name or say no thanks." },
    { id: "2026-10-27-streaks", date: "2026-10-27", title: "Streaks and Milestones", text: "See how many days in a row you have written Paite, and a small celebration at 10, 50, 100 and more verified lines." },
    { id: "2026-10-27-offline", date: "2026-10-27", title: "No Signal? No Problem", text: "If the network drops when you tap Send, your answer waits on your phone and sends by itself when you are back online." },
    { id: "2026-10-27-dash", date: "2026-10-27", title: "For Reviewers: One Dashboard", text: "The reviewer page now opens with every waiting queue in one place: sentences, words, Pau Upa and recordings, and how long the oldest has waited.", href: "/review" },
    { id: "2026-10-27-week", date: "2026-10-27", title: "Your Week", text: "A weekly note of what you sent and what was verified, ready to share as your WhatsApp status." },
    { id: "2026-10-26-look", date: "2026-10-26", title: "A New Look", text: "Blue from top to bottom, sharper text and clearer buttons on every page." },
    { id: "2026-10-26-spell", date: "2026-10-26", title: "Check Spelling", text: "Every Paite box has a Check spelling button. It looks each word up in verified Paite and shows the spellings people have used.", href: null },
    { id: "2026-10-26-danbu", date: "2026-10-26", title: "Spelling Danbu", text: "Every spelling a reviewer has corrected, most common first. It writes itself as they work.", href: "/rules" },
    { id: "2026-10-26-place", date: "2026-10-26", title: "Paite pau koia na zir a?", text: "Say where you learned your Paite, if you like. The map shows how many verified lines come from each place, never who.", href: "/places" },
    { id: "2026-10-26-ask", date: "2026-10-26", title: "Ask a Relative or Friend", text: "The WhatsApp link now opens the same sentence on their phone, so they answer it themselves, with their own name." },
    { id: "2026-10-26-voice", date: "2026-10-26", title: "Aw in Aw: Hear It", text: "Once a reviewer accepts a recording, a play button appears beside that line in the chat above." },
    { id: "2026-10-26-keyboard", date: "2026-10-26", title: "Paite for Your Keyboard", text: "Download the Paite word list for Gboard or AnySoftKeyboard at the bottom of the word list.", href: "/glossary" },
    { id: "2026-10-26-open", date: "2026-10-26", title: "Open Data, Everywhere", text: "Every verified pair now reaches Hugging Face each week, and Zenodo has a new version, 1.1.0.", href: "https://doi.org/10.5281/zenodo.23664981" },
    { id: "2026-10-26-gaps", date: "2026-10-26", title: "Sentences That Fill Gaps", text: "You now get sentences with everyday words that have no Paite example yet, first." },
    { id: "2026-10-26-motion", date: "2026-10-26", title: "A Little Motion", text: "Touch the shawl at the top and it ripples. Number one on Panlate sparkles.", href: "/contributors" },
    { id: "2026-10-26-review", date: "2026-10-26", title: "For Reviewers", text: "Swipe to review on a phone, differences between answers marked, keyboard keys on a computer, and spelling rules and old-style endings shown as you review." },
  ];
  const DAYS = 3, KEY = "pd:news-hidden", OPEN = "pd:news-open";
  const box = document.getElementById("whatsnew");
  if (!box) return;
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  // Every item stays for its own three days, newest first; a newer item never pushes an
  // older one out. The x only closes the box until something new arrives: KEY holds the
  // items it was showing when closed, and the box returns, with all live items, once
  // there is one it has not shown.
  const closedOn = new Set(get(KEY, []));
  const now = Date.now();
  const live = NEWS.filter((n) => now < Date.parse(n.date + "T00:00:00") + DAYS * 86400000);
  if (!live.length || live.every((n) => closedOn.has(n.id))) return;

  const details = box.querySelector("details"), list = box.querySelector("ul");
  box.querySelector(".news-count").textContent = live.length;
  for (const n of live) {
    const li = document.createElement("li"), b = document.createElement("b"), p = document.createElement("span");
    b.textContent = n.title; p.textContent = n.text;
    li.append(b, p);
    if (n.href) { const a = document.createElement("a"); a.href = n.href; a.textContent = "Have a look"; if (/^https?:/.test(n.href)) { a.target = "_blank"; a.rel = "noopener"; } li.append(a); }
    list.append(li);
  }
  details.open = get(OPEN, false); // starts folded, with the count showing, so the sentence stays near the top
  details.addEventListener("toggle", () => set(OPEN, details.open));
  box.querySelector(".news-close").addEventListener("click", () => {
    set(KEY, live.map((n) => n.id));
    box.hidden = true;
  });
  box.hidden = false;
})();
