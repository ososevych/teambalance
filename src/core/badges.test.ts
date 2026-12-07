import { describe, expect, it } from "vitest";
import {
  currentStreak,
  deriveAchievements,
  longestAttendanceRun,
  longestStreak,
  milestoneReached,
  nextMilestone,
  SESSION_MILESTONES,
  SET_MILESTONES,
  streakTier,
} from "./badges.js";
import { replayHistories } from "./replay.js";
import type { Db, PlayerId, SetRecord } from "./types.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];

/** Seeds let a side be made deliberately weaker or stronger, which the
 *  outgrew-your-seeding cases need. */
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

describe("no upset badge, deliberately", () => {
  it("awards nothing for the weaker side winning, however lopsided", () => {
    // "Giant killer" was removed on measurement, not taste. The balancer makes
    // the sides even — the first real session ran at win probabilities of 0.54,
    // 0.61, 0.49, 0.57, 0.50 — so "the weaker side won" recorded which way a
    // coin flip landed, and fired on a fifth of all sets. Raising the bar does
    // not help: no set has ever had a winner who was even a 45% underdog.
    const weakA = Object.fromEntries(SIX_A.map((id) => [id, 1200]));
    const strongB = Object.fromEntries(SIX_B.map((id) => [id, 1800]));
    const kinds = kindsFor(db([set(25, 20)], { ...weakA, ...strongB }), "a1");
    expect(kinds).not.toContain("giant-killer");
    // A 600-point underdog win earns nothing for the upset itself — the only
    // badge here is for having been there on the first evening.
    expect(kinds).toEqual(["day-one"]);
  });
});

describe("outgrew your seeding", () => {
  it("is earned once the rating is a full band above the hand-assigned seed", () => {
    // Seeded low, then wins repeatedly against a much stronger side.
    const lowA = Object.fromEntries(SIX_A.map((id) => [id, 1200]));
    const highB = Object.fromEntries(SIX_B.map((id) => [id, 1800]));
    const wins = Array.from({ length: 8 }, () => set(25, 10));
    expect(kindsFor(db(wins, { ...lowA, ...highB }), "a1")).toContain("outgrew-seed");
  });

  it("is not earned by a player sitting near where they were placed", () => {
    expect(kindsFor(db([set(25, 20), set(20, 25)]), "a1")).not.toContain("outgrew-seed");
  });

  it("re-settles when the seed is changed, because the seed is an input", () => {
    // ADR 0002: raising someone's starting level takes this badge away, and
    // that is correct rather than a bug — the claim is "placed a band too low",
    // so correcting the placement retires the claim.
    const highB = Object.fromEntries(SIX_B.map((id) => [id, 1800]));
    const wins = Array.from({ length: 4 }, () => set(25, 10));
    const seededAt = (rating: number) => Object.fromEntries(SIX_A.map((id) => [id, rating]));

    // Same four sets, same opponents. Seeded at 1200 the gain is +200; seeded
    // at 1700 the same results only earn +132, because the wins are no longer
    // surprising.
    expect(kindsFor(db(wins, { ...seededAt(1200), ...highB }), "a1")).toContain("outgrew-seed");
    expect(kindsFor(db(wins, { ...seededAt(1700), ...highB }), "a1")).not.toContain("outgrew-seed");
  });
});

describe("well travelled", () => {
  /** `a1` shares a side with exactly `count` distinct people, and loses every
   *  set so no other badge fires and muddies the assertion. */
  const manyMates = (count: number): Db => {
    const mates = Array.from({ length: count }, (_, i) => `m${String(i)}`);
    const foes = Array.from({ length: 6 }, (_, i) => `f${String(i)}`);
    const chunks: string[][] = [];
    for (let i = 0; i < mates.length; i += 5) chunks.push(mates.slice(i, i + 5));

    return {
      schemaVersion: 1,
      players: ["a1", ...mates, ...foes].map((id) => ({
        id,
        name: id,
        active: true,
        seedRating: 1500,
      })),
      sessions: [
        {
          id: "s",
          label: "s",
          playersOnCourt: 6,
          attendees: ["a1", ...mates, ...foes],
          lineups: [],
          sets: chunks.map((chunk) => ({
            lineupSeq: 1,
            sideA: { players: ["a1", ...chunk], points: 20 },
            sideB: { players: foes, points: 25 },
          })),
          closedAt: "s",
        },
      ],
    };
  };

  it("is earned after sharing a side with fifteen different people", () => {
    expect(kindsFor(manyMates(15), "a1")).toContain("well-travelled");
  });

  it("is not earned at fourteen", () => {
    expect(kindsFor(manyMates(14), "a1")).not.toContain("well-travelled");
  });

  it("counts team-mates only, never opponents", () => {
    // The badge exists because playing *with* varied people is what breaks the
    // collinearity the rating depends on. Facing them does not.
    const achievements = deriveAchievements(db([set(25, 20)]));
    expect(achievements.get("a1")?.badges.map((b) => b.kind)).not.toContain("well-travelled");
  });
});

describe("day one", () => {
  it("goes to everyone who played the earliest session in the record", () => {
    expect(kindsFor(db([set(25, 20)]), "a1")).toContain("day-one");
  });

  it("does not go to someone who only appears later", () => {
    const d = db([set(25, 20)]);
    const later: Db = {
      ...d,
      players: [...d.players, { id: "late", name: "Late", active: true, seedRating: 1500 }],
      sessions: [
        d.sessions[0]!,
        {
          ...d.sessions[0]!,
          id: "2026-12-06",
          label: "Sun 6 Dec",
          attendees: [...SIX_A, ...SIX_B, "late"],
          sets: [
            {
              lineupSeq: 1,
              sideA: { players: [...SIX_A.slice(0, 5), "late"], points: 25 },
              sideB: { players: SIX_B, points: 20 },
            },
          ],
        },
      ],
    };
    expect(kindsFor(later, "late")).not.toContain("day-one");
    expect(kindsFor(later, "a1")).toContain("day-one");
  });

  it("does not go to someone who attended the first session but never played", () => {
    const d = db([set(25, 20)]);
    d.players.push({ id: "bench", name: "Bench", active: true, seedRating: 1500 });
    d.sessions[0]!.attendees.push("bench");
    expect(kindsFor(d, "bench")).not.toContain("day-one");
  });
});

describe("regular", () => {
  const attending = (pattern: boolean[]): Db => ({
    schemaVersion: 1,
    players: [...SIX_A, ...SIX_B].map((id) => ({ id, name: id, active: true, seedRating: 1500 })),
    sessions: pattern.map((present, index) => ({
      id: `s${String(index)}`,
      label: `s${String(index)}`,
      playersOnCourt: 6,
      attendees: present ? [...SIX_A, ...SIX_B] : SIX_B,
      lineups: [],
      sets: [set(25, 20, present ? SIX_A : SIX_B.slice(0, 6), SIX_B)],
      closedAt: `s${String(index)}`,
    })),
  });

  it("is earned after four sessions in a row", () => {
    expect(kindsFor(attending([true, true, true, true]), "a1")).toContain("regular");
  });

  it("is not earned at three", () => {
    expect(kindsFor(attending([true, true, true]), "a1")).not.toContain("regular");
  });

  it("is broken by a missed session, and counts the longest run", () => {
    expect(kindsFor(attending([true, true, false, true, true]), "a1")).not.toContain("regular");
    const badges = deriveAchievements(attending([true, true, false, true, true, true, true])).get("a1");
    expect(badges?.badges.find((b) => b.kind === "regular")?.count).toBe(4);
  });

  it("counts attendance, so it is earned without playing a set", () => {
    // It is the one badge about turning up rather than playing well.
    const d = attending([true, true, true, true]);
    for (const session of d.sessions) session.sets = [];
    expect(kindsFor(d, "a1")).toContain("regular");
  });

  it("counts sessions in the record, not Sundays on the calendar", () => {
    // A week nobody booked leaves no session, so it cannot break a run.
    expect(longestAttendanceRun(attending([true, true, true, true]).sessions, "a1")).toBe(4);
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
    expect(deriveAchievements(bench).get("z")).toEqual({
      badges: [],
      streak: 0,
      longestStreak: 0,
      setsPlayed: 0,
      sessionsAttended: 0,
    });
  });

  it("is deterministic", () => {
    const d = db([set(25, 10), set(20, 25), set(25, 12)]);
    expect(deriveAchievements(d).get("a1")).toEqual(deriveAchievements(d).get("a1"));
  });
});

describe("milestones", () => {
  /** `n` sessions of `perSession` sets each, with a1 on court for every set
   *  and lost every one — the milestones must not care. */
  const sessions = (n: number, perSession = 1, present = (_i: number) => true): Db => ({
    schemaVersion: 1,
    players: pool(),
    sessions: Array.from({ length: n }, (_, index) => ({
      id: `s${String(index)}`,
      label: `s${String(index)}`,
      playersOnCourt: 6,
      attendees: present(index) ? [...SIX_A, ...SIX_B] : SIX_B,
      lineups: [],
      sets: Array.from({ length: perSession }, () =>
        present(index) ? set(18, 25) : set(25, 18, SIX_B, SIX_B)),
      closedAt: `s${String(index)}`,
    })),
  });
  const badge = (d: Db, kind: string) =>
    deriveAchievements(d).get("a1")?.badges.find((b) => b.kind === kind);

  it("picks the highest tier reached, and none below the first", () => {
    expect(milestoneReached(SET_MILESTONES, 24)).toBe(0);
    expect(milestoneReached(SET_MILESTONES, 25)).toBe(25);
    expect(milestoneReached(SET_MILESTONES, 99)).toBe(50);
    expect(milestoneReached(SET_MILESTONES, 250)).toBe(100);
  });

  it("says how far off the next one is, and stops at the top", () => {
    expect(nextMilestone(SET_MILESTONES, 11)).toEqual({ target: 25, toGo: 14 });
    expect(nextMilestone(SET_MILESTONES, 25)).toEqual({ target: 50, toGo: 25 });
    expect(nextMilestone(SET_MILESTONES, 100)).toBeNull();
  });

  it("awards the sets milestone for sets lost, because it is about turning up", () => {
    const d = sessions(5, 5);
    expect(badge(d, "sets-played")).toMatchObject({ label: "25 sets", count: 25 });
    expect(deriveAchievements(d).get("a1")?.streak).toBe(0);
  });

  it("is not earned at 24 sets", () => {
    expect(badge(sessions(4, 6), "sets-played")).toBeUndefined();
    expect(deriveAchievements(sessions(4, 6)).get("a1")?.setsPlayed).toBe(24);
  });

  it("shows one chip at the highest tier, not one per tier", () => {
    const kinds = (deriveAchievements(sessions(10, 6)).get("a1")?.badges ?? []).filter(
      (b) => b.kind === "sets-played",
    );
    expect(kinds).toHaveLength(1);
    expect(kinds[0]?.count).toBe(50);
  });

  it("counts total sessions, so a missed Sunday does not reset it", () => {
    // Unlike Regular: every third session missed, ten attended in total.
    const d = sessions(15, 1, (i) => i % 3 !== 2);
    expect(deriveAchievements(d).get("a1")?.sessionsAttended).toBe(10);
    expect(badge(d, "sessions-played")).toMatchObject({ label: "10 sessions", count: SESSION_MILESTONES[0] });
    expect(badge(d, "regular")).toBeUndefined();
  });

  it("counts attendance for sessions, not sets", () => {
    const d = sessions(10);
    for (const session of d.sessions) session.sets = [];
    expect(badge(d, "sessions-played")).toBeDefined();
    expect(badge(d, "sets-played")).toBeUndefined();
  });

  it("gives the same milestones to the strongest and the weakest player", () => {
    // a-side loses every set, b-side wins every set: identical turn-out, identical badges.
    const d = sessions(10, 5);
    const all = deriveAchievements(d);
    const milestones = (id: string) =>
      (all.get(id)?.badges ?? []).filter((b) => b.kind === "sets-played" || b.kind === "sessions-played");
    expect(milestones("a1")).toEqual(milestones("b1"));
  });
});
