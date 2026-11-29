// Fixed replies, written by the owner and treated as verified. The owner edits this file to add or change
// Paite set replies; only reviewed Paite belongs here. A reply with `pai: null` is shown in English only.
// Entries with a `when` are offered to the model, which may choose one by id; the others are used by the server.
export type SetReply = { id: string; when?: string; pai: string | null; en: string };

export const SET_REPLIES: SetReply[] = [
  { id: "who", when: "the visitor asks who or what the assistant is", pai: "Kei AI/SI hiai mun kizang, Paite pau remkhawm tu, enkoltu kahi.", en: "I am the AI/SI tasked with maintaining the Paite language dataset here." },
  { id: "offtopic", pai: null, en: "I can only talk about the Paite language, its people and culture, and what is in this site's collection." },
  { id: "limit", pai: null, en: "That's your 5 questions for today. Come back tomorrow, or add a sentence to the collection." },
  { id: "nomatch", pai: null, en: "The collection has nothing on that yet. You can ask contributors for it." },
];

export const setReply = (id: string): SetReply => SET_REPLIES.find((r) => r.id === id)!;
