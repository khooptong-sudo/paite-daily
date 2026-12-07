// The words on the recording page, in ONE place. The owner edits this file to correct the Paite.
// Every Paite line here is a DRAFT. The Paite for the open and archive choices (PARADISEC wording, 7 Dec 2026) is still to be added by the owner. Each line has the English under it on the page.

// Question prompts: the big buttons. Tapping one adds a time mark with this label.
export const PROMPTS = [
  { pck: "Na min, na pa leh na nu min, na suahna mun leh kum.", en: "Your name, your father's and mother's names, where and when you were born." },
  { pck: "Na khua a kipatna.", en: "How your village began." },
  { pck: "Na pu leh pi te thu.", en: "Your grandparents." },
  { pck: "Na naupan lai nuntak dan.", en: "Your childhood." },
  { pck: "Khuavak leh lou nasep.", en: "Farming and the seasons." },
  { pck: "Kumpi leh khuaa ngeina, ki-itna leh kiteenna.", en: "Customs: courtship and marriage." },
  { pck: "Nasan ngaihsutna leh Khristian thu hong tun.", en: "Old beliefs, and the coming of Christianity." },
  { pck: "Na phawk zawk thupiang.", en: "An event you remember most." },
  { pck: "La leh paunak na theih.", en: "Songs and sayings you know." },
  { pck: "Tulai khangthak te kiang a thugen.", en: "What you would tell young people today." },
];

// The three consent choices. `en` must match TERMS.oralOpen / oralWiki / oralArchive in src/consent.ts
// (test/oral.test.ts checks it). The interviewer reads the chosen words aloud at the start of the recording.
export const CHOICES = [
  { value: "open", pck: "", en: "I agree this recording may be heard by anyone on Paite Daily and the Paite Wiki, and its details, time marks and transcript shared in the open dataset under CC BY 4.0. A copy is also kept at PARADISEC, a language archive, where anyone may listen." },
  { value: "wiki", pck: "Hiai thu Paite Wiki ah bek ngaihtheih dingin ka phal. Datasets ah koih ding hi lo.", en: "I agree this recording may be heard on the Paite Wiki only. It is not put in any dataset." },
  { value: "archive", pck: "", en: "I agree this recording is kept in the Paite Daily archive and at PARADISEC, a language archive, closed to the public." },
];

// Said by the interviewer to the elder before the recording starts, and heard at 0:00.
export const NAME_WORDS = {
  show: { pck: "Ka min ka hon langsak ding hi.", en: "My name is shown with this recording." },
  hide: { pck: "Ka min langsak lo in, 'Paite upa khat, ... khua' chih dingin ka phal.", en: "My name is not shown; it says a Paite elder from my village." },
};
export const CONSENT_INTRO = { pck: "Hiai a hong sim te thu a, na thu hon sawm leh hon ngaihtheih ding hi. Na phal hia?", en: "Please read this aloud to the elder. The agreement is the first thing in the recording." };
