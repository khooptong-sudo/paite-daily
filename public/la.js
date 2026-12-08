// La Lehkhiak (src/songs.ts): the song list's search box. Tap-a-word on a song page is in tapword.js.
(() => {
  const q = document.getElementById("la-q");
  if (q) q.addEventListener("input", () => {
    const t = q.value.trim().toLowerCase();
    for (const li of document.querySelectorAll("#la-list li")) li.hidden = !!t && !li.dataset.q.includes(t);
  });
})();
