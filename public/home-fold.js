        // Once opened, the fold stays open on this phone. Storage can throw (private mode): ignore it.
        (() => {
          const d = document.getElementById("details-fold");
          try { if (localStorage.getItem("pd:details") === "1") d.open = true; } catch (e) {}
          d.addEventListener("toggle", () => { try { localStorage.setItem("pd:details", d.open ? "1" : "0"); } catch (e) {} });
        })();
