import { describe, expect, it } from "vitest";
import { currentStreak, deriveAchievements, longestStreak, streakTier } from "./badges.js";
import { replayHistories } from "./replay.js";
import type { Db, PlayerId, SetRecord } from "./types.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];

/** Seeds let a side be made deliberately weaker, which giant-killer needs. */
const pool = (seeds: Record<PlayerId, number> = {}): Db["players"] =>
  [...SIX_A, ...SIX_B].map((id) => ({
    id,
    name: id.toUpperCase(),
    active: true,
    seedRating: seeds[id] ?? 1500,
  }));

const set = (a: number, b: number, sideA = SIX_A, sideB = SIX_B): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: sideA, points: a },
  sideB: { players: sideB, points: b },
});

const db = (sets: SetRecord[], seeds?: Record<PlayerId, number>): Db => ({
  schemaVersion: 1,
  players: pool(seeds),
  sessions: [
    {
      id: "2026-11-29",
      label: "Sun 29 Nov",
      playersOnCourt: 6,
      attendees: [...SIX_A, ...SIX_B],
      lineups: [{ seq: 1, sideA: SIX_A, sideB: SIX_B }],
      sets,
      closedAt: "2026-11-29T13:00:00Z",
    },
  ],
});

const kindsFor = (d: Db, id: PlayerId): string[] =>
  (deriveAchievements(d).get(id)?.badges ?? []).map((b) => b.kind).sort();

describe("clean sweep", () => {
  it("is earned by winning every set of a long enough session", () => {
    expect(kindsFor(db([set(25, 20), set(25, 22), set(25, 23)]), "a1")).toContain("clean-sweep");
  });

  it("is not earned by a session too short to mean anything", () => {
    // Two from two is not a sweep; the minimum is three.
    expect(kindsFor(db([set(25, 20), set(25, 22)]), "a1")).not.toContain("clean-sweep");
  });

  it("is lost by a single dropped set", () => {
    expect(kindsFor(db([set(25, 20), set(22, 25), set(25, 23)]), "a1")).not.toContain("clean-sweep");
  });

  it("follows the player, not the side, across a rebalance", () => {
    // a1 switches sides for the third set and still wins it, so a1 sweeps
    // while their original team-mates do not.
    const swapped = ["a1", "b2", "b3", "b4", "b5", "b6"];
    const others = ["b1", "a2", "a3", "a4", "a5", "a6"];
    const d = db([set(25, 20), set(25, 22), set(25, 18, swapped, others)]);
    expect(kindsFor(d, "a1")).toContain("clean-sweep");
    expect(kindsFor(d, "a2")).not.toContain("clean-sweep");
  });
});

describe("giant killer", () => {
  it("is earned by the weaker side winning, judged on the ratings of the moment", () => {
    const weakA = Object.fromEntries(SIX_A.map((id) => [id, 1300]));
    const strongB = Object.fromEntries(SIX_B.map((id) => [id, 1700]));
    const d = db([set(25, 20)], { ...weakA, ...strongB });
    expect(kindsFor(d, "a1")).toContain("giant-killer");
    expect(kindsFor(d, "b1")).not.toContain("giant-killer");
  });

  it("is not earned by the stronger side winning", () => {
    const strongA = Object.fromEntries(SIX_A.map((id) => [id, 1700]));
    const weakB = Object.fromEntries(SIX_B.map((id) => [id, 1300]));
    expect(kindsFor(db([set(25, 20)], { ...strongA, ...weakB }), "a1")).not.toContain("giant-killer");
  });
});

describe("held the line", () => {
  it("is earned by winning short-handed", () => {
    const five = SIX_A.slice(0, 5);
    const d = db([set(25, 20, five)]);
    expect(kindsFor(d, "a1")).toContain("held-the-line");
  });

  it("is not earned when both sides are full", () => {
    expect(kindsFor(db([set(25, 20)]), "a1")).not.toContain("held-the-line");
  });

  it("is not earned by a seventh player rotating in, who is not short-handed", () => {
    const seven = [...SIX_A, "b6"];
    const five = SIX_B.slice(0, 5);
    // Seven credited, six on court: the OTHER side is the short-handed one.
    expect(kindsFor(db([set(25, 20, seven, five)]), "a1")).not.toContain("held-the-line");
  });
});

describe("demolition", () => {
  it("is earned at a 15-point margin", () => {
    expect(kindsFor(db([set(25, 10)]), "a1")).toContain("demolition");
  });

  it("is not earned at 14", () => {
    expect(kindsFor(db([set(25, 11)]), "a1")).not.toContain("demolition");
  });

  it("goes to the winner only", () => {
    expect(kindsFor(db([set(25, 10)]), "b1")).not.toContain("demolition");
  });
});

describe("streaks", () => {
  const curveOf = (d: Db, id: PlayerId) => replayHistories(d).get(id) ?? [];

  it("counts consecutive wins at the tail and nothing earlier", () => {
    const d = db([set(25, 20), set(20, 25), set(25, 20), set(25, 20)]);
    expect(currentStreak(curveOf(d, "a1"))).toBe(2);
    expect(longestStreak(curveOf(d, "a1"))).toBe(2);
  });

  it("is broken by a loss, and only by a loss", () => {
    const d = db([set(25, 20), set(25, 20), set(20, 25)]);
    expect(currentStreak(curveOf(d, "a1"))).toBe(0);
    expect(longestStreak(curveOf(d, "a1"))).toBe(2);
  });

  it("survives a session the player missed entirely", () => {
    // Premise 8, and the existing promise that nothing happens to you on an
    // evening you were not there.
    const first = db([set(25, 20), set(25, 20)]);
    const withGap: Db = {
      ...first,
      sessions: [
        first.sessions[0]!,
        {
          id: "2026-12-06",
          label: "Sun 6 Dec",
          playersOnCourt: 6,
          attendees: SIX_B,
          lineups: [],
          // a1 is not on either side of this one.
          sets: [set(25, 20, SIX_B.slice(0, 3).concat(["b4", "b5", "b6"]), SIX_B)],
          closedAt: "2026-12-06T13:00:00Z",
        },
        { ...first.sessions[0]!, id: "2026-12-13", label: "Sun 13 Dec", sets: [set(25, 20)] },
      ],
    };
    expect(currentStreak(curveOf(withGap, "a1"))).toBe(3);
  });

  it("tiers at 5, 10 and 15", () => {
    expect([0, 4, 5, 9, 10, 14, 15, 30].map(streakTier)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it("becomes a badge once it reaches the first tier", () => {
    const wins = Array.from({ length: 5 }, () => set(25, 20));
    expect(kindsFor(db(wins), "a1")).toContain("longest-streak");
    expect(kindsFor(db(wins.slice(0, 4)), "a1")).not.toContain("longest-streak");
  });
});

describe("derived, never stored", () => {
  it("re-settles every badge when a score is corrected", () => {
    // ADR 0002: the log is the only state, so fixing a typo fixes the badges.
    const typo = db([set(25, 10), set(25, 22), set(25, 23)]);
    const fixed = db([set(10, 25), set(25, 22), set(25, 23)]);
    expect(kindsFor(typo, "a1")).toContain("clean-sweep");
    expect(kindsFor(typo, "a1")).toContain("demolition");
    expect(kindsFor(fixed, "a1")).not.toContain("clean-sweep");
    expect(kindsFor(fixed, "a1")).not.toContain("demolition");
  });

  it("gives a player who never played no badges and no streak", () => {
    const d = db([set(25, 20)]);
    const bench: Db = {
      ...d,
      players: [...d.players, { id: "z", name: "Z", active: true, seedRating: 1500 }],
    };
    expect(deriveAchievements(bench).get("z")).toEqual({ badges: [], streak: 0, longestStreak: 0 });
  });

  it("is deterministic", () => {
    const d = db([set(25, 10), set(20, 25), set(25, 12)]);
    expect(deriveAchievements(d).get("a1")).toEqual(deriveAchievements(d).get("a1"));
  });
});
