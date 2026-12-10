import { describe, expect, it } from "vitest";
import { absenceOf, absences, returnLabel, withJacksCalls } from "@/lib/nba/availability";
import { LAST_SCORING_PERIOD, scoringPeriodForDate } from "@/lib/nba/calendar";

// Synthetic players; today is scoring period 8 (Oct 27).
const today = 8;
const player = (id: number, injuryStatus = "ACTIVE") => ({ id, injuryStatus });

describe("absenceOf", () => {
  it("keeps a ruled-out player out until ESPN's estimated return", () => {
    const a = absenceOf(player(1), { status: "Out", returnDate: "2026-11-09" }, today)!;
    expect(a.outUntil).toBe(scoringPeriodForDate("2026-11-09"));
    expect(a.season).toBe(false);
    expect(returnLabel(a)).toBe("Expected return: Nov 9");
    expect(returnLabel(a, true)).toBe("Exp. return Nov 9");
  });
  it("marks a return after the fantasy season as out for the season", () => {
    const a = absenceOf(player(1), { status: "Out", returnDate: "2027-04-20" }, today)!;
    expect(a.season).toBe(true);
    expect(a.outUntil).toBeGreaterThan(LAST_SCORING_PERIOD);
    expect(returnLabel(a)).toBe("Out for the season");
  });
  it("treats a passed date as tomorrow and no date as a week", () => {
    expect(absenceOf(player(1), { status: "Out", returnDate: "2026-10-20" }, today)!.outUntil).toBe(
      today + 1,
    );
    expect(absenceOf(player(1, "OUT"), undefined, today)!.outUntil).toBe(today + 7);
  });
  it("ignores day-to-day and healthy players (daily play chances cover them)", () => {
    expect(
      absenceOf(player(1), { status: "Day-To-Day", returnDate: "2026-10-28" }, today),
    ).toBeNull();
    expect(absenceOf(player(1), undefined, today)).toBeNull();
  });
  it("maps a roster to its absences", () => {
    const m = absences(
      [player(1), player(2, "OUT"), player(3)],
      [{ playerId: 1, status: "Out", returnDate: "2026-12-14" }],
      today,
    );
    expect([...m.keys()].sort()).toEqual([1, 2]);
  });
});

describe("Jack's call: out for the season (ADR-075)", () => {
  // Synthetic: ESPN says back Jan 2; Jack has marked him out for the season.
  const feed = [
    { playerId: 1, status: "Out", returnDate: "2027-01-02" },
    { playerId: 2, status: "Out", returnDate: "2027-01-02" },
  ];
  const marked = withJacksCalls(feed, new Set([1]));

  it("counts him out for the season while ESPN lists him out", () => {
    const a = absenceOf(player(1), marked[0], today)!;
    expect(a.season).toBe(true);
    expect(a.byJack).toBe(true);
    expect(a.outUntil).toBeGreaterThan(LAST_SCORING_PERIOD);
    expect(returnLabel(a)).toBe("Out for the season (your call)");
    // An unmarked player keeps ESPN's date.
    expect(absences([player(2)], marked, today).get(2)!.season).toBe(false);
  });

  it("stops applying once ESPN lists him able to play", () => {
    expect(absenceOf(player(1), { ...marked[0]!, status: "Active" }, today)).toBeNull();
    expect(absenceOf(player(1), { ...marked[0]!, status: "Day-To-Day" }, today)).toBeNull();
  });

  it("leaves ESPN's own fields as ESPN sent them (the status log records those)", () => {
    expect(marked[0]).toMatchObject(feed[0]!);
    expect(marked[0]!.returnDate).toBe("2027-01-02");
    expect(marked[1]).toBe(feed[1]);
    expect(withJacksCalls(feed, new Set())).toBe(feed);
  });
});
