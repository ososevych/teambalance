import { describe, expect, it } from "vitest";
import { balanceCost, enumerateSplits, generateSplits, movedPlayers } from "./balance.js";
import { bandOf } from "./stars.js";
import type { PlayerId, SetRecord, Standings } from "./types.js";

/**
 * Rotation: how the teams change over a session.
 *
 * "Try another split" and "Rebalance" are the two ways players rotate between
 * sides, and attendance changes mid-session (late arrivals, early leavers) are
 * when rotation is most likely to go wrong, because the current lineup no
 * longer covers exactly tonight's attendees.
 */

const standingsOf = (ratings: Record<string, number>): Standings =>
  new Map(Object.entries(ratings).map(([id, rating]) => [id, { rating, setsPlayed: 20, stars: bandOf(rating) }]));

const ids = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => `p${String(i).padStart(2, "0")}`);

const flat = (players: PlayerId[]): Standings => standingsOf(Object.fromEntries(players.map((id) => [id, 1500])));

/** A near-flat pool: ratings within a dozen points of each other, as after a
 *  first session from equal seeds. Balance barely constrains the choice. */
const nearFlat = (players: PlayerId[]): Standings =>
  standingsOf(Object.fromEntries(players.map((id, i) => [id, 1494 + ((i * 7) % 5) * 3])));

/** A spread pool, so balance actually constrains the choice. */
const spread = (players: PlayerId[]): Standings =>
  standingsOf(Object.fromEntries(players.map((id, i) => [id, 1750 - i * 23])));

const set = (lineupSeq: number, sideA: PlayerId[], sideB: PlayerId[]): SetRecord => ({
  lineupSeq,
  sideA: { players: [...sideA], points: 25 },
  sideB: { players: [...sideB], points: 21 },
});

/** The same two teams, whichever side is labelled A. */
const samePartition = (
  x: { sideA: PlayerId[]; sideB: PlayerId[] },
  y: { sideA: PlayerId[]; sideB: PlayerId[] },
): boolean => {
  const key = (side: PlayerId[]) => [...side].sort().join(",");
  const a = [key(x.sideA), key(x.sideB)].sort().join(" | ");
  const b = [key(y.sideA), key(y.sideB)].sort().join(" | ");
  return a === b;
};

/** Teams restricted to the players still here, so a leaver does not make two
 *  identical splits look different. */
const restrict = (split: { sideA: PlayerId[]; sideB: PlayerId[] }, here: PlayerId[]) => ({
  sideA: split.sideA.filter((id) => here.includes(id)),
  sideB: split.sideB.filter((id) => here.includes(id)),
});

/** Players present in both the old and the new split whose team changed. */
const realMoves = (
  from: { sideA: PlayerId[]; sideB: PlayerId[] },
  to: { sideA: PlayerId[]; sideB: PlayerId[] },
): PlayerId[] => {
  const before = new Map<PlayerId, "x" | "y">();
  from.sideA.forEach((id) => before.set(id, "x"));
  from.sideB.forEach((id) => before.set(id, "y"));
  // Label-independent: count the smaller of "moved" and "moved if labels swapped".
  const straight: PlayerId[] = [];
  const swapped: PlayerId[] = [];
  for (const [side, label] of [
    [to.sideA, "x"],
    [to.sideB, "y"],
  ] as const) {
    for (const id of side) {
      const was = before.get(id);
      if (was === undefined) continue;
      if (was !== label) straight.push(id);
      else swapped.push(id);
    }
  }
  return straight.length <= swapped.length ? straight : swapped;
};

/** Simulate the Court tab: play `setsPerLineup` sets, press Rebalance, repeat. */
const playEvening = (attendees: PlayerId[], standings: Standings, rebalances: number, setsPerLineup = 2) => {
  const first = generateSplits({ attendees, standings, playersOnCourt: 6 }).shortlist[0]!;
  const lineups = [{ seq: 1, sideA: first.sideA, sideB: first.sideB }];
  const sets: SetRecord[] = [];
  for (let r = 0; r < rebalances; r += 1) {
    const current = lineups[lineups.length - 1]!;
    for (let s = 0; s < setsPerLineup; s += 1) sets.push(set(current.seq, current.sideA, current.sideB));
    const next = generateSplits({
      attendees,
      standings,
      playersOnCourt: 6,
      currentLineup: { sideA: current.sideA },
      currentSession: { sets },
    }).shortlist[0];
    if (!next) break;
    lineups.push({ seq: current.seq + 1, sideA: next.sideA, sideB: next.sideB });
  }
  return lineups;
};

describe("rotation over an evening", () => {
  for (const n of [10, 11, 12, 13, 14]) {
    it(`never brings back a lineup already played tonight (${String(n)} players, flat pool)`, () => {
      const lineups = playEvening(ids(n), flat(ids(n)), 4);
      expect(lineups).toHaveLength(5);
      for (let i = 0; i < lineups.length; i += 1) {
        for (let j = i + 1; j < lineups.length; j += 1) {
          expect(samePartition(lineups[i]!, lineups[j]!), `lineup ${String(j + 1)} repeats lineup ${String(i + 1)}`).toBe(
            false,
          );
        }
      }
    });
  }

  it("never brings back the previous lineup with a spread pool either", () => {
    const players = ids(12);
    const lineups = playEvening(players, spread(players), 4);
    for (let i = 1; i < lineups.length; i += 1) {
      expect(samePartition(lineups[i - 1]!, lineups[i]!)).toBe(false);
    }
  });

  it("moves at least two players on every rebalance, counted label-independently", () => {
    const players = ids(12);
    const lineups = playEvening(players, spread(players), 4);
    for (let i = 1; i < lineups.length; i += 1) {
      expect(realMoves(lineups[i - 1]!, lineups[i]!).length).toBeGreaterThanOrEqual(2);
    }
  });

  /** Pairs who were on the same side in every lineup. */
  const stuckPairs = (players: PlayerId[], lineups: Array<{ sideA: PlayerId[] }>): number => {
    let stuck = 0;
    for (let i = 0; i < players.length; i += 1) {
      for (let j = i + 1; j < players.length; j += 1) {
        const a = players[i]!;
        const b = players[j]!;
        if (lineups.every((l) => l.sideA.includes(a) === l.sideA.includes(b))) stuck += 1;
      }
    }
    return stuck;
  };

  /**
   * L lineups give each player one of 2^L "which side each time" patterns, and
   * two players share a pattern exactly when they were together all evening.
   * By pigeonhole some pairs always are: n players spread as evenly as
   * possible over the patterns gives the minimum — 4, 5 and 6 for 12, 13 and
   * 14 players over three lineups, and zero over five.
   */
  const pigeonholeMinimum = (n: number, lineups: number): number => {
    const patterns = 2 ** lineups;
    const per = Math.floor(n / patterns);
    const extra = n % patterns;
    const pairs = (k: number) => (k * (k - 1)) / 2;
    return extra * pairs(per + 1) + (patterns - extra) * pairs(per);
  };

  // The session penalty grows with the cube of lineups shared. With a linear
  // one the greedy rebalance moved whole trios together in a flat pool: lineup
  // 2 was {0,1,2,6,7,8} and lineup 3 {0,1,2,9,10,11}, so 0, 1 and 2 never left
  // each other all evening — 12 stuck pairs for 12 players where 4 is possible.
  for (const [pool, make] of [
    ["realistic", spread],
    ["near-flat", nearFlat],
    ["flat", flat],
  ] as const) {
    for (const n of [12, 13, 14]) {
      it(`keeps as few as possible together all evening (${String(n)} players, ${pool} pool, 3 lineups)`, () => {
        const players = ids(n);
        const lineups = playEvening(players, make(players), 2);
        expect(stuckPairs(players, lineups)).toBe(pigeonholeMinimum(n, 3));
      });
    }

    for (const n of [10, 11, 12, 13, 14]) {
      it(`keeps nobody together all evening over four rebalances (${String(n)} players, ${pool} pool)`, () => {
        const players = ids(n);
        const lineups = playEvening(players, make(players), 4);
        expect(lineups).toHaveLength(5);
        expect(stuckPairs(players, lineups)).toBe(0);
      });
    }
  }

  it("stays deterministic across a whole evening", () => {
    const players = ids(13);
    expect(playEvening(players, spread(players), 3)).toEqual(playEvening(players, spread(players), 3));
  });

  for (const [pool, make] of [
    ["realistic", spread],
    ["near-flat", nearFlat],
  ] as const) {
    it(`keeps every rebalance inside the tolerance band of the best possible split (${pool} pool)`, () => {
      const players = ids(12);
      const standings = make(players);
      const best = Math.min(
        ...generateSplits({ attendees: players, standings, playersOnCourt: 6 }).shortlist.map((c) => c.balanceCost),
      );
      for (const l of playEvening(players, standings, 4).slice(1)) {
        // The MIN_HAMMING filter may push the best legal split above the global
        // best, but never by more than the band plus what a single swap costs.
        expect(balanceCost(l.sideA, l.sideB, standings, 6)).toBeLessThan(best + 15 + 60);
      }
    });
  }
});

describe("the rotating seventh", () => {
  it("splits fourteen into two sides of seven", () => {
    for (const split of enumerateSplits(ids(14))) {
      expect(split.sideA).toHaveLength(7);
      expect(split.sideB).toHaveLength(7);
    }
  });

  it("does not handicap a side of six against a side of seven: both have six on court", () => {
    const players = ids(13);
    const s = flat(players);
    expect(balanceCost(players.slice(0, 7), players.slice(7), s, 6)).toBeCloseTo(0, 9);
  });

  it("does handicap a side of five against six or seven on court", () => {
    const s = flat(ids(12));
    expect(balanceCost(ids(12).slice(0, 7), ids(12).slice(7), s, 6)).toBeCloseTo(60, 9);
  });

  it("rotates the seventh player too: the extra player is not always the same person", () => {
    // In a flat pool of 13, who sits on the side of seven should change across
    // the evening rather than always being the same seven.
    const players = ids(13);
    const lineups = playEvening(players, flat(players), 3);
    const sevens = lineups.map((l) => [...(l.sideA.length === 7 ? l.sideA : l.sideB)].sort().join(","));
    expect(new Set(sevens).size).toBeGreaterThan(1);
  });
});

describe("rotation after attendance changes mid-session", () => {
  /** Rebalance with tonight's (changed) attendees against a lineup made for the old ones. */
  const rebalanceAfter = (
    before: PlayerId[],
    after: PlayerId[],
    standings: Standings,
  ): {
    current: { sideA: PlayerId[]; sideB: PlayerId[] };
    shortlist: ReturnType<typeof generateSplits>["shortlist"];
  } => {
    const current = generateSplits({ attendees: before, standings, playersOnCourt: 6 }).shortlist[0]!;
    const sets = [set(1, current.sideA, current.sideB)];
    const { shortlist } = generateSplits({
      attendees: after,
      standings,
      playersOnCourt: 6,
      currentLineup: { sideA: current.sideA },
      currentSession: { sets },
    });
    return { current, shortlist };
  };

  /** [name, attendance change, players before, relabelling gap shows in a flat pool] */
  const cases: Array<[string, (p: PlayerId[]) => PlayerId[], number, boolean]> = [
    ["the first attendee leaves (12 → 11)", (p) => p.slice(1), 12, true],
    ["a side-A player leaves (12 → 11)", (p) => p.filter((id) => id !== "p05"), 12, true],
    ["the first attendee leaves (11 → 10)", (p) => p.slice(1), 11, false],
    ["two leave from the larger side (13 → 11)", (p) => p.filter((id) => id !== "p00" && id !== "p03"), 13, true],
    ["a latecomer arrives (11 → 12)", (p) => [...p, "late"], 11, false],
    ["a latecomer arrives (12 → 13)", (p) => [...p, "late"], 12, false],
  ];

  for (const [name, change, n, flatGap] of cases) {
    const before = ids(n);
    const after = change(before);
    for (const [pool, make] of [
      ["spread", spread],
      ["flat", flat],
    ] as const) {
      // KNOWN GAP (flat pool, someone leaves side A): the MIN_HAMMING filter
      // compares side LABELS, and after a leaver the current lineup's side A
      // can be the smaller side, which enumerateSplits never produces for an
      // odd count. The very same teams relabelled then count as "everyone
      // moved" and pass the filter into the shortlist. Only the session penalty
      // keeps them from being picked. In a spread pool they fall outside the
      // tolerance band by luck of the ratings, which is why only flat fails.
      const knownGap = pool === "flat" && flatGap;
      (knownGap ? it.fails : it)(`never offers the same teams back, just relabelled, when ${name} (${pool} pool)`, () => {
        const standings = make([...before, "late"]);
        const { current, shortlist } = rebalanceAfter(before, after, standings);
        const stillHere = restrict(current, after);
        for (const candidate of shortlist) {
          expect(samePartition(restrict(candidate, after), stillHere)).toBe(false);
        }
      });
    }

    for (const [pool, make] of [
      ["spread", spread],
      ["flat", flat],
    ] as const) {
      it(`moves at least two players who were already playing when ${name} (${pool} pool)`, () => {
        const standings = make([...before, "late"]);
        const { current, shortlist } = rebalanceAfter(before, after, standings);
        const next = shortlist[0]!;
        expect(realMoves(restrict(current, after), next).length).toBeGreaterThanOrEqual(2);
      });
    }
  }

  // KNOWN GAP: movedPlayers walks tonight's attendees, so a latecomer who was
  // not in the previous lineup at all counts as having changed side. The Court
  // tab then writes "swapped … and <latecomer>", and the latecomer also counts
  // towards MIN_HAMMING, so one real move plus a latecomer passes as a swap.
  it.fails("does not report a latecomer as 'swapped'", () => {
    const before = ids(11);
    const after = [...before, "late"];
    const standings = spread(after);
    const { current, shortlist } = rebalanceAfter(before, after, standings);
    // The Court tab's "swapped X and Y" note is built from movedPlayers.
    expect(movedPlayers({ sideA: current.sideA }, shortlist[0]!, after)).not.toContain("late");
  });

  it("does not report a whole team as 'swapped' when only the labels flipped", () => {
    const before = ids(12);
    const after = before.slice(1); // the first attendee leaves
    const standings = spread(before);
    const { current, shortlist } = rebalanceAfter(before, after, standings);
    const moved = movedPlayers({ sideA: current.sideA }, shortlist[0]!, after);
    expect(moved.length).toBe(realMoves(restrict(current, after), shortlist[0]!).length);
  });
});
