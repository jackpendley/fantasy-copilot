// Daily lineup optimizer. Every rostered player gets a slot (starting, bench or IR):
// first maximize projected points in starting slots, then make as few moves as possible.
// Players whose game has started are locked in place, as ESPN enforces.

import { hungarian } from "./assignment";
import { BENCH, IR, expandSlots, isStartingSlot, slotAccepts, type Position } from "./slots";

export interface LineupPlayer {
  id: number;
  eligible: readonly Position[];
  /** Expected fantasy points today if he starts (0 when he has no game). */
  value: number;
  /** Slot type he occupies right now, e.g. "UTIL" or "BE". */
  currentSlot: string;
  /** His game has started: he cannot move. */
  locked?: boolean;
  /** ESPN allows him in the IR slot (ruled out / on injured reserve). */
  irEligible?: boolean;
}

export interface Move {
  playerId: number;
  from: string;
  to: string;
}

export interface LineupResult {
  slotOf: Map<number, string>;
  /** Projected points of the starting lineup. */
  points: number;
  moves: Move[];
}

// Points dominate: a move costs less than 0.001 projected points.
const POINT_SCALE = 1000;
const FORBIDDEN = 1e12;

/** `full`: no active spot is free, so a healed player may stay in the IR slot he's in. */
function allowed(player: LineupPlayer, slot: string, full: boolean): boolean {
  if (player.locked) return slot === player.currentSlot;
  if (slot === IR) return Boolean(player.irEligible) || (full && player.currentSlot === IR);
  return slotAccepts(slot, player.eligible);
}

export function optimizeLineup(
  players: readonly LineupPlayer[],
  slotCounts: Record<string, number>,
): LineupResult {
  // ESPN basketball benches are unlimited (`isBenchUnlimited`): a slot nobody can fill stays
  // empty and the extra player sits. The roster's size still holds: with every active spot
  // taken, a lineup change alone can't bring a player off IR (that needs a cut), unless a
  // teammate allowed there takes the slot he frees (ADR-080).
  const slots = [
    ...expandSlots({ ...slotCounts, [BENCH]: 0 }),
    ...Array<string>(players.length).fill(BENCH),
  ];
  const irCount = slots.filter((s) => s === IR).length;
  const activeSpots = expandSlots(slotCounts).length - irCount;
  const over = players.length - activeSpots;
  // How many IR slots must hold a player for everyone to fit.
  const mustHold = Math.min(
    Math.max(0, over),
    irCount,
    players.filter((p) => allowed(p, IR, true)).length,
  );
  const firstIR = slots.indexOf(IR);
  // Pad to a square matrix with phantom players who fit anywhere at no cost (but leave the IR
  // slots that must hold someone).
  const cost = slots.map((_, row) =>
    slots.map((slot, col) => {
      const p = players[row];
      if (!p) return slot === IR && col < firstIR + mustHold ? FORBIDDEN : 0;
      if (!allowed(p, slot, mustHold > 0)) return FORBIDDEN;
      const points = isStartingSlot(slot) ? p.value * POINT_SCALE : 0;
      const move = slot === p.currentSlot ? 0 : 1;
      return move - points;
    }),
  );
  const colOfRow = hungarian(cost);

  const slotOf = new Map<number, string>();
  let points = 0;
  const moves: Move[] = [];
  players.forEach((p, row) => {
    const col = colOfRow[row]!;
    if (cost[row]![col]! >= FORBIDDEN) {
      throw new Error(`no legal slot for player ${p.id}`);
    }
    const slot = slots[col]!;
    slotOf.set(p.id, slot);
    if (isStartingSlot(slot)) points += p.value;
    if (slot !== p.currentSlot) moves.push({ playerId: p.id, from: p.currentSlot, to: slot });
  });
  return { slotOf, points, moves };
}

/** Points the lineup scores as currently set (locked or not). */
export function currentPoints(players: readonly LineupPlayer[]): number {
  return players.reduce((a, p) => a + (isStartingSlot(p.currentSlot) ? p.value : 0), 0);
}

/**
 * The best starting lineup's players, picked greedily by value. Greedy is exact here: players
 * and slot capacities form a transversal matroid, so adding the most valuable player that
 * still fits (via an augmenting path) never has to be undone. Much faster than `optimizeLineup`,
 * which also minimizes moves; use this when only the points matter.
 */
export function greedyStarters<T>(
  players: readonly T[],
  value: (p: T) => number,
  eligible: (p: T) => readonly Position[],
  openSlots: readonly string[],
): T[] {
  return greedyLineup(players, value, eligible, openSlots, false).starters;
}

/** Kinds of player a lineup may have room for. */
export const ROOM_KINDS = {
  guard: ["PG", "SG"],
  forward: ["SF", "PF"],
  center: ["C"],
} as const satisfies Record<string, readonly Position[]>;

/**
 * greedyStarters, plus how many more players of each kind could still start (`room`): the
 * lineup's open slots, counted the way that matters. A swingman who could fill a guard or a
 * forward slot doesn't decide which of them is "the" open one: a guard has room if adding one
 * (and re-seating the others) puts him in the lineup.
 */
export function greedyLineup<T>(
  players: readonly T[],
  value: (p: T) => number,
  eligible: (p: T) => readonly Position[],
  openSlots: readonly string[],
  /** Count the room (off: starters only, as greedyStarters). */
  withRoom = true,
): { starters: T[]; room: Room } {
  // Each value once (the sort would otherwise ask for it O(n log n) times); the stable sort keeps
  // ties in input order.
  const values = players.map((p) => value(p));
  const order = players.map((_, i) => i).sort((a, b) => values[b]! - values[a]!);
  const elig = players.map((p) => slotMask(eligible(p), openSlots));
  const { seated, room } = seatGreedy(order, elig, openSlots, withRoom);
  return { starters: seated.map((i) => players[i]!), room };
}

export type Room = Record<keyof typeof ROOM_KINDS, number>;

/**
 * greedyLineup's core, on bitmasks: seats players by index, best first (`order`), each into an
 * open slot its mask (`elig[i]`, from slotMask) allows, and counts the room. `among` limits it
 * to the players whose bit is set (up to 31 players; -1: everyone in `order`). Callers that
 * solve many lineups from one roster sort once and reuse the order: any subset's best-first
 * order is the whole roster's with the others left out.
 */
export function seatGreedy(
  order: readonly number[],
  elig: ArrayLike<number>,
  openSlots: readonly string[],
  withRoom: boolean,
  among = -1,
): { seated: number[]; room: Room } {
  const slots = openSlots.length;
  const n = elig.length;
  // Augmenting path: seat player `pi` (or, from n on, an added player of mask `extra`), moving
  // others along. A path that fails changes no slot: a slot is only reassigned on the way back
  // from a success.
  let seen = 0;
  let extra = 0;
  const place = (owner: Int32Array, pi: number): boolean => {
    const m = pi < n ? elig[pi]! : extra;
    for (let s = 0; s < slots; s++) {
      if ((seen >> s) & 1 || !((m >> s) & 1)) continue;
      seen |= 1 << s;
      if (owner[s] === -1 || place(owner, owner[s]!)) {
        owner[s] = pi;
        return true;
      }
    }
    return false;
  };
  const owner = new Int32Array(slots).fill(-1);
  const seated: number[] = [];
  for (let k = 0; k < order.length && seated.length < slots; k++) {
    const i = order[k]!;
    if (among !== -1 && !((among >> i) & 1)) continue;
    seen = 0;
    if (place(owner, i)) seated.push(i);
  }
  const room = { guard: 0, forward: 0, center: 0 };
  if (!withRoom) return { seated, room };
  for (const kind of Object.keys(ROOM_KINDS) as (keyof typeof ROOM_KINDS)[]) {
    const trial = owner.slice();
    extra = slotMask(ROOM_KINDS[kind], openSlots);
    seen = 0;
    while (place(trial, n + room[kind])) {
      room[kind]++;
      seen = 0;
    }
  }
  return { seated, room };
}

// Slot masks by eligibility list and slot list: both are long-lived arrays (a player's
// positions, a league's open slots), so each mask is worked out once.
const masks = new WeakMap<readonly string[], WeakMap<readonly Position[], number>>();

/** The open slots (by index) that take a player with these positions; at most 31 slots. */
export function slotMask(eligible: readonly Position[], openSlots: readonly string[]): number {
  if (openSlots.length > 31) throw new Error("greedyLineup: more than 31 starting slots");
  let bySlots = masks.get(openSlots);
  if (!bySlots) masks.set(openSlots, (bySlots = new WeakMap()));
  let m = bySlots.get(eligible);
  if (m === undefined) {
    m = 0;
    for (let s = 0; s < openSlots.length; s++)
      if (slotAccepts(openSlots[s]!, eligible)) m |= 1 << s;
    bySlots.set(eligible, m);
  }
  return m;
}
