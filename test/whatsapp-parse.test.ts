import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script module, no types
import { assignThreads, detectDateOrder, parseExport, pseudonymize } from "../scripts/whatsapp-parse.mjs";

const NNBSP = " ";
const LRM = "‎";

const android = [
  "12/01/2024, 21:05 - Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them. Tap to learn more.",
  "12/01/2024, 21:05 - Thang created group \"Lai Gelhdan\"",
  "12/01/2024, 21:06 - Thang: Ka ding hi, ka ding ahi",
  "a kibang lo hiam?",
  "12/01/2024, 21:07 - +91 98765 43210: @919876500000 hi?",
  "12/01/2024, 21:08 - Niang: <Media omitted>",
  "12/01/2024, 21:09 - Niang: This message was deleted",
  "13/01/2024, 08:00 - Thang: Thupuak <This message was edited>",
  "13/01/2024, 08:01 - Thang changed the subject to \"Lai: Gelhdan\"",
  "13/01/2024, 08:02 - Niang: PTT-20240113-WA0001.opus (file attached)",
].join("\r\n");

const iphone = [
  `[1/12/24, 9:05:33${NNBSP}PM] Lai Gelhdan: ${LRM}Messages and calls are end-to-end encrypted.`,
  `[1/12/24, 9:06:00${NNBSP}PM] Thang: Ka ding hi`,
  `[1/13/24, 12:15:00${NNBSP}AM] Niang: ${LRM}<attached: 00000012-AUDIO-2024-01-13.opus>`,
  `[1/13/24, 12:16:00${NNBSP}AM] Niang: ${LRM}image omitted`,
  `[1/13/24, 12:17:00${NNBSP}AM] Lai Gelhdan: ${LRM}Thang added Mang`,
].join("\n");

describe("whatsapp export parser", () => {
  it("parses an Android export: senders, continuation lines, system, media, deleted, edited", () => {
    const { messages, order, skippedLines } = parseExport(android);
    expect(order).toBe("dmy");
    expect(skippedLines).toBe(0);
    expect(messages[4].mediaType).toBe("unknown");
    expect(messages.map((m: any) => m.kind)).toEqual(["system", "system", "message", "message", "media", "deleted", "message", "system", "media"]);
    expect(messages[2]).toMatchObject({ at: "2024-01-12T21:06", sender: "Thang", text: "Ka ding hi, ka ding ahi\na kibang lo hiam?", line: 3 });
    expect(messages[3].sender).toBe("+91 98765 43210");
    expect(messages[6]).toMatchObject({ text: "Thupuak", edited: true });
    expect(messages[7]).toMatchObject({ kind: "system", sender: null });
    expect(messages[8]).toMatchObject({ attachment: "PTT-20240113-WA0001.opus", mediaType: "audio" });
  });

  it("parses an iPhone export: 12-hour clock, seconds, month-first, U+200E system lines", () => {
    const { messages, order } = parseExport(iphone);
    expect(order).toBe("mdy");
    expect(messages.map((m: any) => [m.kind, m.at])).toEqual([
      ["system", "2024-01-12T21:05:33"],
      ["message", "2024-01-12T21:06:00"],
      ["media", "2024-01-13T00:15:00"],
      ["media", "2024-01-13T00:16:00"],
      ["system", "2024-01-13T00:17:00"],
    ]);
    expect(messages[2]).toMatchObject({ attachment: "00000012-AUDIO-2024-01-13.opus", mediaType: "audio", sender: "Niang" });
    expect(messages[3]).toMatchObject({ mediaType: "image", text: "" });
    expect(messages[4].sender).toBeNull();
  });

  it("detects date order and accepts an override", () => {
    expect(detectDateOrder(["5/6/24, 10:00 - A: x"])).toBe("dmy");
    expect(detectDateOrder(["2024-06-05, 10:00 - A: x"])).toBe("ymd");
    expect(parseExport("5/6/24, 10:00 - A: x", { order: "mdy" }).messages[0].at).toBe("2024-05-06T10:00");
    expect(() => detectDateOrder(["13/1/24, 10:00 - A: x", "1/13/24, 10:00 - A: y"])).toThrow();
  });

  it("does not take a timestamp-like line inside a message as a new message", () => {
    const { messages } = parseExport("12/01/2024, 21:05 - A: line one\n12/01/2024 is a date\nend");
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe("line one\n12/01/2024 is a date\nend");
  });

  it("cuts threads on gaps and pseudonymizes senders and @-mentions", () => {
    const { messages } = parseExport(android);
    assignThreads(messages, 60);
    expect(messages.map((m: any) => m.thread)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2]);
    const key = pseudonymize(messages);
    expect(key).toEqual({ Thang: "Member 1", "+91 98765 43210": "Member 2", Niang: "Member 3" });
    expect(messages[3].text).toBe("@[number] hi?");
    expect(JSON.stringify(messages)).not.toContain("98765");
  });
});
