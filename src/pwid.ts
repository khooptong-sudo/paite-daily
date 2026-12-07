export type PwKind = "A" | "S" | "P" | "E";

/** Permanent wiki ID from a row id: PW-A-000123 (article), PW-S- (source), PW-P- (passage), PW-E- (place, clan or person). */
export const pwId = (kind: PwKind, n: number): string => `PW-${kind}-${String(n).padStart(6, "0")}`;

export function parsePwId(s: string): { kind: PwKind; n: number } | null {
  const m = /^PW-([ASPE])-(\d{6,})$/.exec(s);
  const n = m ? Number(m[2]) : 0;
  return m && Number.isSafeInteger(n) && n >= 1 ? { kind: m[1] as PwKind, n } : null;
}

