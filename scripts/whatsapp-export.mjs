// Turns a WhatsApp "Export chat" .txt into JSON Lines, one message per line, for reading and for
// drafting grammar lessons. Runs offline; nothing leaves this machine.
//   node scripts/whatsapp-export.mjs <chat.txt> [--out file.jsonl] [--gap 60] [--order dmy|mdy|ymd]
//                                    [--pseudonymize] [--since YYYY-MM-DD]
// Unzip a "with media" export first and pass the _chat.txt / "WhatsApp Chat with ….txt" inside.
// Keep exports and output in the git-ignored whatsapp/ folder: they hold members' own words.
// --pseudonymize writes "Member N" for senders and a separate <out>.key.json to map them back.
import { readFileSync, writeFileSync } from "node:fs";
import { assignThreads, parseExport, pseudonymize } from "./whatsapp-parse.mjs";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const bool = (name) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const out = flag("--out");
const gap = Number(flag("--gap") ?? 60);
const order = flag("--order");
const since = flag("--since");
const anon = bool("--pseudonymize");
const input = args[0];
if (!input || args.length > 1 || !(gap > 0) || (order && !["dmy", "mdy", "ymd"].includes(order))) {
  console.error("usage: node scripts/whatsapp-export.mjs <chat.txt> [--out file.jsonl] [--gap 60] [--order dmy|mdy|ymd] [--pseudonymize] [--since YYYY-MM-DD]");
  process.exit(2);
}

const parsed = parseExport(readFileSync(input, "utf8"), { order });
let messages = parsed.messages;
if (since) messages = messages.filter((m) => m.at >= since);
assignThreads(messages, gap);
const key = anon ? pseudonymize(messages) : null;

const target = out ?? input.replace(/\.txt$/i, "") + ".jsonl";
writeFileSync(target, messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
if (key) writeFileSync(target.replace(/\.jsonl$/i, "") + ".key.json", JSON.stringify(key, null, 2) + "\n");

const count = (k) => messages.filter((m) => m.kind === k).length;
const media = {};
for (const m of messages) if (m.kind === "media") media[m.mediaType] = (media[m.mediaType] ?? 0) + 1;
const people = new Set(messages.map((m) => m.sender).filter(Boolean));
console.log(JSON.stringify({
  file: target,
  dateOrder: parsed.order,
  from: messages[0]?.at ?? null,
  to: messages.at(-1)?.at ?? null,
  messages: count("message"),
  media,
  system: count("system"),
  deleted: count("deleted"),
  edited: messages.filter((m) => m.edited).length,
  senders: people.size,
  threads: messages.at(-1)?.thread ?? 0,
  linesBeforeFirstMessage: parsed.skippedLines,
}, null, 2));
