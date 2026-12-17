// Laigelhdan "Check yourself": tap a spelling, see whether it is right. Nothing is stored or sent.
(() => {
  const z = document.querySelector(".lg-quiz");
  if (!z) return;
  z.hidden = false;
  z.querySelectorAll(".lg-q").forEach((q) => {
    const a = q.querySelector(".lg-a"), bs = q.querySelectorAll("button");
    bs.forEach((b) => b.addEventListener("click", () => {
      bs.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      a.textContent = (b.textContent === q.dataset.right ? "Right." : "Not right. Write " + q.dataset.right + ".") + (q.dataset.note ? " " + q.dataset.note : "");
    }));
  });
})();
