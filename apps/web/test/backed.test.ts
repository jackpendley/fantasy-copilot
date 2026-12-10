import { describe, expect, it } from "vitest";
import { addVerdict, backedSim } from "@/lib/nba/backed";
import type { ShownSim, ShownState } from "@/lib/nba/move-shown";

// Cards show ± as two standard errors; these cases are the Moves page's numbers on Dec 7.
const sim = (title: number, titlePm: number, pBetter: number, wins: number, winsPm: number) =>
  ({
    title: { d: title, se: titlePm / 2 },
    playoffs: { d: 0, se: 0 },
    seed1: { d: 0, se: 0 },
    wins: { d: wins, se: winsPm / 2 },
    seasons: 40_000,
    deep: true,
    pBetter,
    pBest: null,
    refining: false,
    dropped: false,
    pick: false,
  }) satisfies ShownSim;

describe("backedSim (ADR-074)", () => {
  it("backs a move with at least an 80% chance of raising the title odds", () => {
    expect(backedSim(sim(0.2, 0.1, 0.99, 0.03, 0.01))).toBe(true); // Gillespie
    expect(backedSim(sim(0.1, 0.2, 0.8, 0.07, 0.02))).toBe(true);
  });

  it("otherwise needs expected wins clearly up, with the title not leaning down", () => {
    // Nembhard (Dec 7): title 58%, wins +0.05 ± 0.01.
    expect(backedSim(sim(0.0, 0.1, 0.58, 0.05, 0.01))).toBe(true);
    // Jalen Williams: title 28%, wins +0.01 ± 0.01.
    expect(backedSim(sim(-0.1, 0.2, 0.28, 0.01, 0.01))).toBe(false);
    // Title leaning down: wins alone don't back it.
    expect(backedSim(sim(-0.1, 0.2, 0.42, 0.02, 0.01))).toBe(false);
  });

  it("never backs a move stopped early as clearly worse", () => {
    expect(backedSim({ ...sim(0.5, 0.1, 0.99, 0.1, 0.01), dropped: true })).toBe(false);
  });
});

describe("addVerdict", () => {
  const view = (entries: [string, ShownSim | null, ShownState][]) => ({
    sims: Object.fromEntries(entries.flatMap(([k, s]) => (s ? [[k, s]] : []))),
    states: Object.fromEntries(entries.map(([k, , st]) => [k, st])),
  });
  const weak = sim(-0.1, 0.2, 0.28, 0.01, 0.01);
  const good = sim(0.5, 0.1, 0.99, 0.04, 0.01);

  it("keeps an add when any of its drops is backed", () => {
    const v = view([
      ["a:green", weak, "current"],
      ["a:caruso", good, "current"],
    ]);
    expect(addVerdict(["a:green", "a:caruso"], v)).toBe("backed");
  });

  it("folds an add only once every drop has numbers and none is backed", () => {
    const v = view([
      ["a:green", weak, "current"],
      ["a:reed", weak, "updating"],
    ]);
    expect(addVerdict(["a:green", "a:reed"], v)).toBe("folded");
  });

  it("keeps showing an add while a drop is still being checked", () => {
    expect(
      addVerdict(
        ["a:green", "a:reed"],
        view([
          ["a:green", weak, "current"],
          ["a:reed", null, "loading"],
        ]),
      ),
    ).toBe("pending");
    expect(addVerdict(["a:green"], view([["a:green", weak, "refining"]]))).toBe("pending");
    // No deep check at all (the quick checks on Vercel): shown as before.
    expect(addVerdict(["a:green"], { sims: {}, states: {} })).toBe("pending");
  });
});
