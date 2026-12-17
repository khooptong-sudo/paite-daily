  // Zozam AI chat (askcard.js, then chat.js) loads when its card is within 400px of the screen, or on the first touch, click or key.
  (() => {
    const card = document.getElementById("chat");
    let io = null, done = false;
    const evs = ["pointerdown", "keydown", "touchstart"];
    const go = () => {
      if (done) return;
      done = true;
      if (io) io.disconnect();
      evs.forEach((e) => removeEventListener(e, go, true));
      for (const src of ["/askcard.js", "/chat.js"]) { const s = document.createElement("script"); s.src = src; s.async = false; document.body.append(s); }
    };
    const arm = () => {
      evs.forEach((e) => addEventListener(e, go, { capture: true, passive: true }));
      if (card && "IntersectionObserver" in window) { io = new IntersectionObserver((r) => { if (r.some((x) => x.isIntersecting)) go(); }, { rootMargin: "400px" }); io.observe(card); }
      else go();
    };
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", arm); else arm();
  })();
