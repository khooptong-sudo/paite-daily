(() => {
  const f = document.getElementById("cert-form"), out = document.getElementById("cert-out");
  const say = (t) => { out.textContent = ""; const p = document.createElement("p"); p.className = "meta"; p.textContent = t; out.append(p); };
  const post = (code, act, note) => fetch("/review/api/certificates/" + encodeURIComponent(code) + "/" + act, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note }) });
  const look = async (code) => {
    let r; try { r = await fetch("/review/api/certificates/" + encodeURIComponent(code)); } catch { return say("Could not load. Try again."); }
    if (r.status === 404) return say("No certificate has this code.");
    if (!r.ok) return say("Could not load. Try again.");
    const c = await r.json(); out.textContent = "";
    const p = document.createElement("p"); p.textContent = c.name + " · " + c.title + " · " + new Date(c.issued_at).toISOString().slice(0, 10); out.append(p);
    const b = document.createElement("button"); b.type = "button";
    if (c.revoked_at) {
      const q = document.createElement("p"); q.className = "meta"; q.textContent = "Withdrawn" + (c.revoked_note ? ": " + c.revoked_note : "") + "."; out.append(q);
      b.textContent = "Restore";
      b.onclick = async () => { b.disabled = true; const x = await post(c.code, "undo", ""); if (x.ok) look(c.code); else { b.disabled = false; say("Could not restore. Try again."); } };
    } else {
      const l = document.createElement("label"), i = document.createElement("input"); i.maxLength = 300; i.placeholder = "Short reason (required)"; l.append("Reason ", i); out.append(l);
      b.textContent = "Withdraw";
      b.onclick = async () => { if (!i.value.trim()) { i.focus(); return; } b.disabled = true; const x = await post(c.code, "revoke", i.value.trim()); if (x.ok) look(c.code); else { b.disabled = false; say("Could not withdraw. Try again."); } };
    }
    out.append(b);
  };
  f.addEventListener("submit", (e) => { e.preventDefault(); look(document.getElementById("cert-code").value.trim()); });
})();
