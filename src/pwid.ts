export type PwKind = "A" | "S" | "P";

/** Permanent wiki ID from a row id: PW-A-000123 (article), PW-S- (source), PW-P- (passage). */
export const pwId = (kind: PwKind, n: number): string => `PW-${kind}-${String(n).padStart(6, "0")}`;

export function parsePwId(s: string): { kind: PwKind; n: number } | null {
  const m = /^PW-([ASP])-(\d{6,})$/.exec(s);
  const n = m ? Number(m[2]) : 0;
  return m && Number.isSafeInteger(n) && n >= 1 ? { kind: m[1] as PwKind, n } : null;
}

/** Hide anything that looks like a phone number (10 or more digits) before showing source text. */
export const maskPhones = (s: string): string => s.replace(/\+?\d[\d ().-]{8,}\d/g, (m) => (m.match(/\d/g)!.length >= 10 ? "[number hidden]" : m));
