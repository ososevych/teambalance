import { describe, expect, it } from "vitest";
import { deriveSessionSummaries } from "./sessionSummary.js";
import type { Db, PlayerId } from "./types.js";

/**
 * Six players, so a side is three a side and `playersOnCourt` stays honest.
 * Seeds are spread so a band crossing is reachable within a session.
 */
const player = (id: string, seedRating: number) => ({
  id,
  name: id.toUpperCase(),
  active: true,
  seedRating,
});

const set = (a: PlayerId[], b: PlayerId[], pointsA: number, pointsB: number) => ({
  lineupSeq: 1,
  sideA: { players: a, points: pointsA },
  sideB: { players: b, points: pointsB },
});

const session = (id: string, sets: ReturnType<typeof set>[], attendees: PlayerId[]) => ({
  id,
  label: id,
  playersOnCourt: 6,
  attendees,
  lineups: [{ seq: 1, sideA: attendees.slice(0, 3), sideB: attendees.slice(3) }],
  sets,
  closedAt: "2026-01-01T00:00:00.000Z",
});

const ALL = ["a", "b", "c", "d", "e", "f"];

const dbWith = (sessions: Db["sessions"]): Db => ({
  schemaVersion: 1,
  players: ALL.map((id) => player(id, 1500)),
  sessions,
});

describe("deriveSessionSummaries", () => {
  it("reports a line only for players credited with a set", () => {
    const db = dbWith([
      session("s1", [set(["a", "b", "c"], ["d", "e", "f"], 25, 20)], [...ALL, "ghost"]),
    ]);
    db.players.push(player("ghost", 1500));

    const summary = deriveSessionSummaries(db).get("s1");

    expect(summary?.lines.map((line) => line.id).sort()).toEqual(ALL);
  });

  it("reads the rating going in off the curve, not a second replay", () => {
    const db = dbWith([
      session(
        "s1",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 18),
        ],
        ALL,
      ),
    ]);

    const line = deriveSessionSummaries(db).get("s1")?.lines.find((l) => l.id === "a");

    expect(line?.ratingBefore).toBe(1500);
    expect(line?.setsPlayed).toBe(2);
    expect(line?.setsWon).toBe(2);
    expect(line?.delta).toBe(line!.ratingAfter - 1500);
    expect(line?.delta).toBeGreaterThan(0);
  });

  it("carries each session's own figures, not the running total", () => {
    const db = dbWith([
      session("s1", [set(["a", "b", "c"], ["d", "e", "f"], 25, 20)], ALL),
      session("s2", [set(["a", "b", "c"], ["d", "e", "f"], 25, 20)], ALL),
    ]);

    const summaries = deriveSessionSummaries(db);
    const first = summaries.get("s1")?.lines.find((l) => l.id === "a");
    const second = summaries.get("s2")?.lines.find((l) => l.id === "a");

    // The second session starts where the first finished.
    expect(second?.ratingBefore).toBe(first?.ratingAfter);
    // And reports only its own move, not the two added together.
    expect(second?.delta).toBeLessThan(first!.delta + second!.delta);
  });

  it("picks the player who won the most sets", () => {
    const db = dbWith([
      session(
        "s1",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "d", "e"], ["b", "c", "f"], 25, 20),
        ],
        ALL,
      ),
    ]);

    const summary = deriveSessionSummaries(db).get("s1");

    expect(summary?.best?.id).toBe("a");
    expect(summary?.best?.setsWon).toBe(3);
    expect(summary?.tiedWithBest).toEqual([]);
  });

  it("breaks a tie on sets won by the bigger rating move", () => {
    // This is how a tie actually arises here. A side's players all share one
    // expected score, so seeding them apart does NOT move them apart — what
    // separates two people who won the same sets on the same side is the K
    // ramp: the newer player's rating is still allowed to move faster.
    //
    // So "g" stands in for "b" in the first session, leaving b with no sets
    // played going into the second. Both then win all three of session two,
    // and b — provisional, a and c settled by three sets — gains more.
    const db: Db = {
      schemaVersion: 1,
      players: [...ALL, "g"].map((id) => player(id, 1500)),
      sessions: [
        session(
          "s1",
          [
            set(["a", "c", "d"], ["e", "f", "g"], 25, 20),
            set(["a", "c", "d"], ["e", "f", "g"], 25, 20),
            set(["a", "c", "d"], ["e", "f", "g"], 25, 20),
          ],
          ["a", "c", "d", "e", "f", "g"],
        ),
        session(
          "s2",
          [
            set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
            set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
            set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          ],
          ALL,
        ),
      ],
    };

    const summary = deriveSessionSummaries(db).get("s2");

    expect(summary?.best?.setsWon).toBe(3);
    expect(summary?.best?.id).toBe("b");
    // a and c matched the win count and are named as having done so.
    expect(summary?.tiedWithBest.map((line) => line.id)).toEqual(["a", "c"]);
    for (const matched of summary!.tiedWithBest) {
      expect(matched.setsWon).toBe(summary!.best!.setsWon);
      expect(summary!.best!.delta).toBeGreaterThan(matched.delta);
    }
  });

  it("falls through to name when the move ties too", () => {
    // Same side, same sets, same sets-played: nothing can separate them, and
    // the order must still be fixed rather than whatever the log happens to
    // yield — a best player that changed between reloads would read as the app
    // changing its mind.
    const db = dbWith([
      session(
        "s1",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      ),
    ]);

    const summary = deriveSessionSummaries(db).get("s1");

    expect(summary?.best?.id).toBe("a");
    expect(summary?.tiedWithBest.map((line) => line.id)).toEqual(["b", "c"]);
    expect(new Set(summary!.lines.slice(0, 3).map((l) => l.delta)).size).toBe(1);
  });

  it("has no best player when no set was played", () => {
    const db = dbWith([session("s1", [], ALL)]);

    const summary = deriveSessionSummaries(db).get("s1");

    expect(summary?.best).toBeNull();
    expect(summary?.lines).toEqual([]);
    expect(summary?.widestMove).toBe(0);
    expect(summary?.anyNewBadges).toBe(false);
  });

  it("orders the lines by rating move, biggest gain first", () => {
    const db = dbWith([
      session(
        "s1",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      ),
    ]);

    const deltas = deriveSessionSummaries(db).get("s1")?.lines.map((line) => line.delta) ?? [];

    expect(deltas).toEqual([...deltas].sort((x, y) => y - x));
    expect(deltas[0]).toBeGreaterThan(0);
    expect(deltas.at(-1)).toBeLessThan(0);
  });

  it("scales to the widest move of the evening, in either direction", () => {
    const db = dbWith([
      session("s1", [set(["a", "b", "c"], ["d", "e", "f"], 25, 10)], ALL),
    ]);

    const summary = deriveSessionSummaries(db).get("s1");
    const widest = Math.max(...summary!.lines.map((line) => Math.abs(line.delta)));

    expect(summary?.widestMove).toBe(widest);
  });

  it("awards a badge to the session that earned it, and to no other", () => {
    // Three sets won by the same three players is a clean sweep, and the rule
    // needs at least three sets — so session one awards it and session two,
    // which runs only two, does not.
    const db = dbWith([
      session(
        "s1",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      ),
      session(
        "s2",
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      ),
    ]);

    const summaries = deriveSessionSummaries(db);
    const sweptIn = (id: string) =>
      summaries
        .get(id)!
        .lines.filter((line) => line.newBadges.some((badge) => badge.kind === "clean-sweep"))
        .map((line) => line.id);

    expect(sweptIn("s1").sort()).toEqual(["a", "b", "c"]);
    expect(sweptIn("s2")).toEqual([]);
    expect(summaries.get("s1")?.anyNewBadges).toBe(true);
  });

  it("does not re-award a badge the player already held", () => {
    // Two identical three-set sessions: both are clean sweeps, and each is
    // credited to its own session rather than the second repeating the first.
    const sweep = (id: string) =>
      session(
        id,
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      );
    const summaries = deriveSessionSummaries(dbWith([sweep("s1"), sweep("s2")]));

    for (const id of ["s1", "s2"]) {
      const badges =
        summaries.get(id)?.lines.find((line) => line.id === "a")?.newBadges ?? [];
      const sweeps = badges.filter((badge) => badge.kind === "clean-sweep");
      expect(sweeps).toHaveLength(1);
      expect(sweeps[0]?.sessionId).toBe(id);
    }
  });

  it("counts a milestone as new only in the session that reached it", () => {
    // 25 sets is the first sets-played milestone. Twelve three-set sessions
    // carry player a past it, and only one of them awarded it.
    const sessions = Array.from({ length: 12 }, (_, i) =>
      session(
        `s${String(i + 1)}`,
        [
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
          set(["a", "b", "c"], ["d", "e", "f"], 20, 25),
          set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
        ],
        ALL,
      ),
    );
    const summaries = deriveSessionSummaries(dbWith(sessions));

    const awarded = [...summaries].filter(([, summary]) =>
      summary.lines.some(
        (line) => line.id === "a" && line.newBadges.some((b) => b.kind === "sets-played"),
      ),
    );

    expect(awarded).toHaveLength(1);
    // 3 sets a session, so the 25th set falls in the ninth.
    expect(awarded[0]?.[0]).toBe("s9");
  });

  it("reports a band change against the band the rating went in at", () => {
    // Bands start at 1275 / 1425 / 1575 / 1725. The winning side is seeded just
    // under 1425 and the losing side just over 1575, so one upset carries the
    // winners up a band and the losers down one — both directions in one
    // session, and `starsBefore` has to come from the rating going in rather
    // than from the seed or from the band they ended on.
    const db: Db = {
      schemaVersion: 1,
      players: [
        player("a", 1420),
        player("b", 1420),
        player("c", 1420),
        player("d", 1580),
        player("e", 1580),
        player("f", 1580),
      ],
      sessions: [
        session("s1", [set(["a", "b", "c"], ["d", "e", "f"], 25, 10)], ALL),
      ],
    };

    const summary = deriveSessionSummaries(db).get("s1");
    const winner = summary?.lines.find((l) => l.id === "a");
    const loser = summary?.lines.find((l) => l.id === "d");

    expect(winner?.starsBefore).toBe(2);
    expect(winner?.starsAfter).toBe(3);
    expect(loser?.starsBefore).toBe(4);
    expect(loser?.starsAfter).toBe(3);
    expect(summary?.bandUp.map((l) => l.id).sort()).toEqual(["a", "b", "c"]);
    expect(summary?.bandDown.map((l) => l.id).sort()).toEqual(["d", "e", "f"]);
  });

  it("re-settles everything when a score is corrected", () => {
    const sets = [
      set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
      set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
      set(["a", "b", "c"], ["d", "e", "f"], 25, 20),
    ];
    const swept = deriveSessionSummaries(dbWith([session("s1", sets, ALL)]));
    expect(swept.get("s1")?.best?.setsWon).toBe(3);

    // The third set was really a loss. The sweep, and the best player, go with it.
    const corrected = deriveSessionSummaries(
      dbWith([
        session("s1", [sets[0]!, sets[1]!, set(["a", "b", "c"], ["d", "e", "f"], 20, 25)], ALL),
      ]),
    );

    expect(corrected.get("s1")?.best?.setsWon).toBe(2);
    expect(
      corrected
        .get("s1")
        ?.lines.flatMap((line) => line.newBadges)
        .filter((badge) => badge.kind === "clean-sweep"),
    ).toEqual([]);
  });
});
