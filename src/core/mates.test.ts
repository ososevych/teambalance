import { describe, expect, it } from "vitest";
import { distinctMates, mateCounts, mateWins, tiesFor } from "./mates.js";
import type { Db, PlayerId, SetRecord } from "./types.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];

const pool = (ids: PlayerId[]): Db["players"] =>
  ids.map((id) => ({ id, name: id.toUpperCase(), active: true, seedRating: 1500 }));

const set = (sideA: PlayerId[], sideB: PlayerId[], a = 25, b = 20): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: sideA, points: a },
  sideB: { players: sideB, points: b },
});

const db = (sets: SetRecord[], ids = [...SIX_A, ...SIX_B]): Db => ({
  schemaVersion: 1,
  players: pool(ids),
  sessions: [
    {
      id: "2026-11-29T10:00:00Z",
      label: "Sun 29 Nov",
      playersOnCourt: 6,
      attendees: ids,
      lineups: [],
      sets,
      closedAt: "2026-11-29T13:00:00Z",
    },
  ],
});

const tie = (d: Db, subject: PlayerId, other: PlayerId, setsPlayed: number): number =>
  tiesFor(mateCounts(d), subject, setsPlayed).find((t) => t.id === other)?.together ?? 0;

describe("mate counts", () => {
  it("counts a pair once per set they shared a side in", () => {
    const d = db([set(SIX_A, SIX_B), set(SIX_A, SIX_B)]);
    expect(tie(d, "a1", "a2", 2)).toBe(2);
  });

  it("does not count opponents as mates", () => {
    const d = db([set(SIX_A, SIX_B)]);
    expect(tie(d, "a1", "b1", 1)).toBe(0);
  });

  it("counts a pair who swapped onto the same side later", () => {
    // a1 and b1 start opposed, then share a side for one set.
    const d = db([set(SIX_A, SIX_B), set(["a1", "b1", "a3", "a4", "a5", "a6"], ["a2", "b2", "b3", "b4", "b5", "b6"])]);
    expect(tie(d, "a1", "b1", 2)).toBe(1);
  });

  it("ignores lineups that were never played", () => {
    // A lineup is the plan; a set record is the record (#7). Only the record counts.
    const d = db([]);
    d.sessions[0]!.lineups = [{ seq: 1, sideA: SIX_A, sideB: SIX_B }];
    expect(mateCounts(d).size).toBe(0);
  });

  it("stores each pair once, not once per direction", () => {
    const d = db([set(["a1", "a2"], ["b1", "b2"])]);
    // Two pairs: a1-a2 and b1-b2.
    expect(mateCounts(d).size).toBe(2);
  });

  it("counts the rotating seventh, who is credited like everyone else", () => {
    const seven = [...SIX_A, "a7"];
    const d = db([set(seven, SIX_B)], [...seven, ...SIX_B]);
    expect(tie(d, "a7", "a1", 1)).toBe(1);
  });
});

describe("a player's ties", () => {
  it("are strongest first", () => {
    const d = db([
      set(SIX_A, SIX_B),
      set(["a1", "a2", "b1", "b2", "b3", "b4"], ["a3", "a4", "a5", "a6", "b5", "b6"]),
    ]);
    const ties = tiesFor(mateCounts(d), "a1", 2);
    expect(ties[0]!.id).toBe("a2");
    expect(ties[0]!.together).toBe(2);
    expect(ties.map((t) => t.together)).toEqual([...ties.map((t) => t.together)].sort((p, q) => q - p));
  });

  it("break equal counts by id, so the same log always gives the same order", () => {
    const d = db([set(SIX_A, SIX_B)]);
    const once = tiesFor(mateCounts(d), "a1", 1).map((t) => t.id);
    const twice = tiesFor(mateCounts(d), "a1", 1).map((t) => t.id);
    expect(once).toEqual(twice);
    expect(once).toEqual(["a2", "a3", "a4", "a5", "a6"]);
  });

  it("exclude the subject", () => {
    const d = db([set(SIX_A, SIX_B)]);
    expect(tiesFor(mateCounts(d), "a1", 1).map((t) => t.id)).not.toContain("a1");
  });

  it("express share against the subject's own sets, so it is asymmetric", () => {
    // a1 plays two sets; a newcomer n plays only the second, alongside a1.
    const ids = [...SIX_A, "n", ...SIX_B];
    const d = db([set(SIX_A, SIX_B), set(["a1", "n", "a3", "a4", "a5", "a6"], SIX_B)], ids);
    const counts = mateCounts(d);
    expect(tiesFor(counts, "a1", 2).find((t) => t.id === "n")!.share).toBe(0.5);
    expect(tiesFor(counts, "n", 1).find((t) => t.id === "a1")!.share).toBe(1);
  });

  it("give a share of zero rather than dividing by no sets", () => {
    const d = db([set(SIX_A, SIX_B)]);
    expect(tiesFor(mateCounts(d), "a1", 0).every((t) => t.share === 0)).toBe(true);
  });

  it("reach 1 for a pair who were never split up", () => {
    const d = db([set(SIX_A, SIX_B), set(SIX_A, SIX_B), set(SIX_A, SIX_B)]);
    expect(tiesFor(mateCounts(d), "a1", 3).find((t) => t.id === "a2")!.share).toBe(1);
  });
});

describe("distinct mates", () => {
  it("counts people, not sets", () => {
    const d = db([set(SIX_A, SIX_B), set(SIX_A, SIX_B)]);
    expect(distinctMates(mateCounts(d), "a1").size).toBe(5);
  });

  it("grows as a player meets new team-mates", () => {
    const d = db([set(SIX_A, SIX_B), set(["a1", "b1", "b2", "b3", "b4", "b5"], ["a2", "a3", "a4", "a5", "a6"])]);
    expect(distinctMates(mateCounts(d), "a1").size).toBe(10);
  });

  it("is empty for a player who has not played", () => {
    const d = db([set(SIX_A, SIX_B)], [...SIX_A, ...SIX_B, "never"]);
    expect(distinctMates(mateCounts(d), "never").size).toBe(0);
  });
});

describe("wins together", () => {
  it("counts only sets where both players were on the winning side", () => {
    const d = db([
      set(SIX_A, SIX_B, 25, 18), // A wins
      set(SIX_A, SIX_B, 20, 25), // B wins
      set(SIX_A, SIX_B, 25, 22), // A wins
    ]);
    const counts = mateCounts(d);
    const wins = mateWins(d);
    const a1ToA2 = tiesFor(counts, "a1", 3, wins).find((t) => t.id === "a2")!;
    expect(a1ToA2.together).toBe(3);
    expect(a1ToA2.won).toBe(2);
    expect(a1ToA2.winRate).toBeCloseTo(2 / 3, 6);

    const b1ToB2 = tiesFor(counts, "b1", 3, wins).find((t) => t.id === "b2")!;
    expect(b1ToB2.together).toBe(3);
    expect(b1ToB2.won).toBe(1);
    expect(b1ToB2.winRate).toBeCloseTo(1 / 3, 6);
  });
});
