// Hide phone numbers and email addresses in public text and datasets. Output only: stored rows are never changed.
const PHONE = /\+?\(?\d(?:[ ()-]{0,2}\d){9,13}/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

export function hideContacts(s: string): string {
  const phones = s.replace(PHONE, (m, i: number) => {
    if (/[\d.]/.test(s[i - 1] ?? "") || /^(?:\d|\.\d)/.test(s.slice(i + m.length, i + m.length + 2))) return m;
    const d = m.replace(/\D/g, "");
    const core = d.replace(/^(?:0091|091|00|91|0)(?=\d{10}$)/, ""); // country or trunk prefix before a 10-digit mobile
    const ok = (core.length === 10 && /^[6-9]/.test(core)) || (d.length === 11 && d[0] === "0");
    if (!ok || /ISBN(?:-1[03])?:?\s*$/i.test(s.slice(Math.max(0, i - 12), i))) return m;
    return "[number hidden]";
  });
  return phones.replace(EMAIL, (m) => (/@lamkalabs\.com$/i.test(m) ? m : "[email hidden]"));
}

/** True when hideContacts would change the text: a phone number or email that was not masked. */
export function hasContacts(s: string): boolean {
  return hideContacts(s) !== s;
}
