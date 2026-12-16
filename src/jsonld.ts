/** A JSON-LD script tag. User text cannot break out: < > & become \u escapes inside the JSON string values. */
export function ldScript(obj: unknown): string {
  const json = JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
  return `<script type="application/ld+json">${json}</script>`;
}
export const LAMKA = { "@type": "Organization", name: "Lamka Labs", url: "https://lamkalabs.com" };
export const DICT_SET = { "@type": "DefinedTermSet", name: "Paite–English Dictionary", url: "https://paite.lamkalabs.com/dictionary" };
