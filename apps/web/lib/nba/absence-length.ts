// Test 5a's model (MODEL_CARD pre-registration 2026-12-11): games a player listed Out will miss
// of his team's next H, from the official report's reason group and the games he has already
// missed in a row. Shared by Part H (official reports) and Part L (the live log).

/** Horizon: his team's next games counted. */
export const H = 10;
/** Pseudo-rows each level is shrunk with. */
const K = 20;

export type AbsenceGroup =
  | "personal"
  | "suspension"
  | "recondition"
  | "concussion"
  | "rest"
  | "illness"
  | "major"
  | "other injury";

const MAJOR = [
  "surgery",
  "surgical",
  "repair",
  "tear",
  "torn",
  "rupture",
  "acl",
  "pcl",
  "dislocation",
  "thrombosis",
  "fracture",
];

/** The pre-registered group of an official-report reason; null for ones left out. */
export function absenceGroup(reason: string | null | undefined): AbsenceGroup | null {
  const r = (reason ?? "").trim().toLowerCase();
  if (r.startsWith("g league") || r.startsWith("trade pending") || r.startsWith("ineligible"))
    return null;
  if (r.startsWith("personal reasons") || r.startsWith("not with team")) return "personal";
  if (r.includes("suspension")) return "suspension";
  if (r.startsWith("return to competition")) return "recondition";
  if (r.startsWith("concussion")) return "concussion";
  if (r.startsWith("rest") || r.startsWith("coach's decision") || r.includes("injury management"))
    return "rest";
  // The injury type: after ";" ("Injury/Illness - Left Thumb; Fracture", through 2025-26), or,
  // in 2026-27's reports, which dropped the ";", everything after "Injury/Illness - ".
  const body = r.startsWith("injury/illness - ") ? r.slice("injury/illness - ".length) : r;
  const type = body.includes(";") ? body.slice(body.indexOf(";") + 1) : body;
  if (type.includes("illness")) return "illness";
  if (MAJOR.some((k) => type.includes(k))) return "major";
  return "other injury";
}

/** Games already missed in a row, binned. */
export function durationBin(missed: number): string {
  if (missed === 0) return "0";
  if (missed <= 2) return "1-2";
  if (missed <= 6) return "3-6";
  if (missed <= 14) return "7-14";
  if (missed <= 29) return "15-29";
  return "30+";
}

export interface AbsenceUnit {
  season: number;
  day: string;
  player: number;
  group: AbsenceGroup;
  /** His team's games he missed in a row before this one. */
  missedBefore: number;
  /** His team's games from this one he missed before playing again (≤ H). */
  m: number;
  reason: string;
}

/** The fitted means, for freezing and for production. */
export interface AbsenceTable {
  h: number;
  k: number;
  overall: number;
  duration: Record<string, { n: number; sum: number }>;
  group: Record<string, { n: number; sum: number }>;
  cell: Record<string, { n: number; sum: number }>;
}

export function fitTable(units: Pick<AbsenceUnit, "group" | "missedBefore" | "m">[]): AbsenceTable {
  const t: AbsenceTable = { h: H, k: K, overall: 0, duration: {}, group: {}, cell: {} };
  const add = (o: Record<string, { n: number; sum: number }>, key: string, m: number) => {
    o[key] ??= { n: 0, sum: 0 };
    o[key]!.n++;
    o[key]!.sum += m;
  };
  for (const u of units) {
    const b = durationBin(u.missedBefore);
    add(t.duration, b, u.m);
    add(t.group, u.group, u.m);
    add(t.cell, `${u.group}|${b}`, u.m);
  }
  t.overall = units.reduce((a, u) => a + u.m, 0) / Math.max(1, units.length);
  return t;
}

/** Duration-only: the mean by bin (the overall mean for a bin never seen). */
export function predictDuration(t: AbsenceTable, missedBefore: number): number {
  const d = t.duration[durationBin(missedBefore)];
  return d && d.n ? d.sum / d.n : t.overall;
}

/**
 * Reason × duration: the cell's mean, shrunk toward the group's mean, which is shrunk toward
 * the duration-only mean for his bin (K pseudo-rows each).
 */
export function predictReason(t: AbsenceTable, group: AbsenceGroup, missedBefore: number): number {
  const dur = predictDuration(t, missedBefore);
  const g = t.group[group] ?? { n: 0, sum: 0 };
  const groupMean = (g.sum + t.k * dur) / (g.n + t.k);
  const c = t.cell[`${group}|${durationBin(missedBefore)}`] ?? { n: 0, sum: 0 };
  return (c.sum + t.k * groupMean) / (c.n + t.k);
}

export function absenceModel(fit: AbsenceUnit[]) {
  const table = fitTable(fit);
  return {
    table,
    duration: (u: Pick<AbsenceUnit, "missedBefore">) => predictDuration(table, u.missedBefore),
    reason: (u: Pick<AbsenceUnit, "group" | "missedBefore">) =>
      predictReason(table, u.group, u.missedBefore),
  };
}
