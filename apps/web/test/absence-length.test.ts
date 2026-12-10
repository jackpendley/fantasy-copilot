import { describe, expect, it } from "vitest";
import {
  absenceGroup,
  durationBin,
  fitTable,
  predictDuration,
  predictReason,
} from "@/lib/nba/absence-length";

describe("absenceGroup (test 5a's pre-registered groups)", () => {
  it("maps the official report's reasons", () => {
    expect(absenceGroup("Personal Reasons")).toBe("personal");
    expect(absenceGroup("Not With Team")).toBe("personal");
    expect(absenceGroup("League Suspension")).toBe("suspension");
    expect(absenceGroup("Return to Competition Reconditioning")).toBe("recondition");
    expect(absenceGroup("Concussion Protocol")).toBe("concussion");
    expect(absenceGroup("Rest")).toBe("rest");
    expect(absenceGroup("Injury/Illness - Left Knee; Injury Management")).toBe("rest");
    expect(absenceGroup("Injury/Illness - Illness")).toBe("illness");
    expect(absenceGroup("Injury/Illness - Left Knee; ACL Repair")).toBe("major");
    expect(absenceGroup("Injury/Illness - Right Foot; Stress Fracture")).toBe("major");
    expect(absenceGroup("Injury/Illness - Left Ankle; Sprain")).toBe("other injury");
  });

  it("reads 2026-27's reports, which dropped the ';' before the injury type", () => {
    expect(absenceGroup("Injury/Illness - Left Calf Strain")).toBe("other injury");
    expect(absenceGroup("Injury/Illness - Left 5th Metatarsal Fracture")).toBe("major");
    expect(absenceGroup("Injury/Illness - Right ACL Repair / Surgery")).toBe("major");
    expect(absenceGroup("Injury/Illness - Illness")).toBe("illness");
    expect(absenceGroup("G League - On Assignment")).toBeNull();
  });

  it("leaves out roster reasons that aren't absences", () => {
    expect(absenceGroup("G League - Two-Way")).toBeNull();
    expect(absenceGroup("Trade Pending")).toBeNull();
    expect(absenceGroup("Ineligible To Play")).toBeNull();
  });
});

describe("the absence-length model", () => {
  // Synthetic: short sprains, long personal absences.
  const units = [
    ...Array.from({ length: 40 }, () => ({
      group: "other injury" as const,
      missedBefore: 0,
      m: 2,
    })),
    ...Array.from({ length: 40 }, () => ({ group: "personal" as const, missedBefore: 0, m: 10 })),
  ];
  const t = fitTable(units);

  it("bins games already missed", () => {
    expect([0, 1, 3, 7, 15, 30].map(durationBin)).toEqual([
      "0",
      "1-2",
      "3-6",
      "7-14",
      "15-29",
      "30+",
    ]);
  });

  it("duration-only ignores the reason; reason x duration shrinks toward it", () => {
    expect(predictDuration(t, 0)).toBe(6);
    // Cell mean 10 (40 rows), group mean (400 + 20 x 6) / 60, then (400 + 20 x that) / 60.
    const groupMean = (400 + 20 * 6) / 60;
    expect(predictReason(t, "personal", 0)).toBeCloseTo((400 + 20 * groupMean) / 60, 10);
    // A group never seen falls back to the duration-only mean.
    expect(predictReason(t, "concussion", 0)).toBeCloseTo(6, 10);
  });
});
