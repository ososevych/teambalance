import { describe, expect, it } from "vitest";
import { replay, replayAll, replayHistories } from "./replay.js";
import { bandOf } from "./stars.js";
import type { Db, Session, SetRecord } from "./types.js";

/** 1v1 sessions keep the arithmetic short while exercising the whole pipeline. */
const duel = (a: number, b: number): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: ["x"], points: a },
  sideB: { players: ["y"], points: b },
});

const session = (id: string, sets: SetRecord[], closed: boolean): Session => ({
  id,
  label: id,
  playersOnCourt: 2,
  attendees: ["x", "y"],
  lineups: [{ seq: 1, sideA: ["x"], sideB: ["y"] }],
  sets,
  closedAt: closed ? `${id}T21:00:00Z` : null,
});

const db = (sessions: Session[]): Db => ({
  schemaVersion: 1,
  players: [
    { id: "x", name: "X", active: true, seedRating: 1500 },
    { id: "y", name: "Y", active: true, seedRating: 1500 },
  ],
  sessions,
});

const standing = (d: Db, id: string) => {
  const s = replay(d).get(id);
  if (!s) throw new Error("missing");
  return s;
};

describe("replay", () => {
  it("starts every player at their seeded rating, not a shared constant", () => {
    const seeded: Db = {
      schemaVersion: 1,
      players: [
        { id: "x", name: "X", active: true, seedRating: 1800 },
        { id: "y", name: "Y", active: true, seedRating: 1200 },
      ],
      sessions: [],
    };
    expect(standing(seeded, "x")).toMatchObject({ rating: 1800, stars: 5, setsPlayed: 0 });
    expect(standing(seeded, "y")).toMatchObject({ rating: 1200, stars: 1, setsPlayed: 0 });
  });

  it("counts every credited player, including a rotating seventh", () => {
    const seven: Db = {
      schemaVersion: 1,
      players: Array.from({ length: 13 }, (_, i) => ({
        id: `p${i}`,
        name: `P${i}`,
        active: true,
        seedRating: 1500,
      })),
      sessions: [
        {
          id: "s",
          label: "s",
          playersOnCourt: 6,
          attendees: Array.from({ length: 13 }, (_, i) => `p${i}`),
          lineups: [],
          sets: [
            {
              lineupSeq: 1,
              sideA: { players: ["p0", "p1", "p2", "p3", "p4", "p5", "p6"], points: 25 },
              sideB: { players: ["p7", "p8", "p9", "p10", "p11", "p12"], points: 20 },
            },
          ],
          closedAt: null,
        },
      ],
    };
    const result = replay(seven);
    // All seven on the larger side are rated, and all move identically — six
    // are on court at all times, so no handicap applies in either direction.
    const sideA = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"].map((id) => result.get(id)!);
    expect(sideA.every((s) => s.setsPlayed === 1)).toBe(true);
    expect(new Set(sideA.map((s) => s.rating)).size).toBe(1);
    expect(sideA[0]!.rating).toBeGreaterThan(1500);
  });

  it("rates the sets of an open session and moves its bands too", () => {
    // ADR 0004: there is no boundary to wait for. This test asserted the
    // opposite before, and the reversal is the behaviour change.
    const open = db([session("2026-11-29", [duel(10, 25), duel(10, 25), duel(10, 25), duel(10, 25)], false)]);
    const x = standing(open, "x");
    expect(x.rating).toBeLessThan(1425);
    expect(x.stars).toBe(bandOf(x.rating));
    expect(x.stars).toBe(2);
  });
});

describe("the band is always the zone the rating sits in", () => {
  // Replaces the demotion-lag suite, deleted with ADR 0004. The old rule could
  // report a band the rating was not in; the point of the new one is that it
  // cannot, so this is a property over the whole log rather than three cases.
  const histories = [
    [session("2026-11-15", [duel(23, 25)], true)],
    [session("2026-11-15", [duel(23, 25)], true), session("2026-11-22", [duel(10, 25), duel(10, 25), duel(10, 25), duel(10, 25)], true)],
    [session("2026-11-15", [duel(10, 25), duel(10, 25), duel(10, 25)], true), session("2026-11-22", [duel(25, 10), duel(25, 12)], true)],
    [session("2026-11-15", [duel(25, 8), duel(25, 8), duel(25, 8), duel(25, 8), duel(25, 8)], true)],
  ];

  it("never reports a band other than bandOf(rating), on any history", () => {
    for (const sessions of histories) {
      for (const id of ["x", "y"]) {
        const s = standing(db(sessions), id);
        expect(s.stars).toBe(bandOf(s.rating));
      }
    }
  });

  it("closing a session changes no standing at all", () => {
    // Closing used to be what evaluated stars. Now it is pure bookkeeping, and
    // this is the assertion that keeps it that way.
    const sets = [duel(10, 25), duel(10, 25), duel(10, 25), duel(10, 25)];
    const open = replay(db([session("2026-11-29", sets, false)]));
    const closed = replay(db([session("2026-11-29", sets, true)]));
    for (const id of ["x", "y"]) {
      expect(closed.get(id)).toEqual(open.get(id));
    }
  });

  it("drops a band as soon as the rating does, with no one-session grace", () => {
    const collapse = db([
      session("2026-11-15", [duel(23, 25)], true),
      session("2026-11-22", [duel(10, 25), duel(10, 25), duel(10, 25), duel(10, 25)], true),
    ]);
    const x = standing(collapse, "x");
    expect(x.rating).toBeLessThan(1425);
    expect(x.stars).toBe(2);
  });
});

describe("rating histories", () => {
  const log = db([
    session("2026-11-22", [duel(25, 20), duel(18, 25)], true),
    session("2026-11-29", [duel(25, 10), duel(25, 23), duel(12, 25)], true),
  ]);

  it("emits one point per credited set, in order", () => {
    const h = replayHistories(log).get("x")!;
    expect(h).toHaveLength(5);
    expect(h.map((p) => p.sessionId)).toEqual([
      "2026-11-22", "2026-11-22", "2026-11-29", "2026-11-29", "2026-11-29",
    ]);
    expect(h.map((p) => p.setIndex)).toEqual([0, 1, 0, 1, 2]);
    expect(h.map((p) => p.won)).toEqual([true, false, true, true, false]);
  });

  it("ends exactly where the standing ends", () => {
    // The equality that stops the curve and the ladder drifting apart.
    const { standings, histories } = replayAll(log);
    for (const id of ["x", "y"]) {
      const h = histories.get(id)!;
      expect(h[h.length - 1]!.rating).toBe(standings.get(id)!.rating);
      expect(h[h.length - 1]!.stars).toBe(standings.get(id)!.stars);
      expect(h).toHaveLength(standings.get(id)!.setsPlayed);
    }
  });

  it("has deltas that sum to the whole move from the seed", () => {
    const { standings, histories } = replayAll(log);
    const h = histories.get("x")!;
    const summed = h.reduce((acc, p) => acc + p.delta, 1500);
    expect(summed).toBe(standings.get("x")!.rating);
  });

  it("carries every band as the zone of its own point", () => {
    for (const p of replayHistories(log).get("x")!) {
      expect(p.stars).toBe(bandOf(p.rating));
    }
  });

  it("gives a player who never played an empty curve, not a missing one", () => {
    const withBench: Db = {
      ...log,
      players: [...log.players, { id: "z", name: "Z", active: true, seedRating: 1500 }],
    };
    expect(replayHistories(withBench).get("z")).toEqual([]);
  });

  it("re-draws the curve when a score is corrected", () => {
    const wrong = replayHistories(db([session("2026-11-22", [duel(25, 10)], true)])).get("x")!;
    const fixed = replayHistories(db([session("2026-11-22", [duel(10, 25)], true)])).get("x")!;
    expect(wrong[0]!.delta).toBeGreaterThan(0);
    expect(fixed[0]!.delta).toBeLessThan(0);
  });
});

describe("corrections", () => {
  it("re-settles the whole history when a score is fixed", () => {
    const wrong = db([session("2026-11-22", [duel(25, 10)], true)]);
    const fixed = db([session("2026-11-22", [duel(10, 25)], true)]);
    expect(standing(wrong, "x").rating).toBeGreaterThan(1500);
    expect(standing(fixed, "x").rating).toBeLessThan(1500);
  });

  it("is deterministic", () => {
    const d = db([session("2026-11-22", [duel(25, 20), duel(18, 25)], true)]);
    expect(replay(d).get("x")).toEqual(replay(d).get("x"));
  });

  it("rejects a set referencing an unknown player", () => {
    const broken = db([session("2026-11-22", [{ lineupSeq: 1, sideA: { players: ["ghost"], points: 25 }, sideB: { players: ["y"], points: 10 } }], true)]);
    expect(() => replay(broken)).toThrow(/unknown player "ghost"/);
  });
});
