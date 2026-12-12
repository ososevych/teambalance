import { describe, expect, it } from "vitest";
import { attendanceOf, derivePlayedWeeks, weekStartOf } from "./weeks.js";
import type { Db, PlayerId, Session, SetRecord } from "./types.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];
const ALL = [...SIX_A, ...SIX_B];

const pool = (ids: PlayerId[]): Db["players"] =>
  ids.map((id) => ({ id, name: id.toUpperCase(), active: true, seedRating: 1500 }));

const set = (a: number, b: number, sideA = SIX_A, sideB = SIX_B): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: sideA, points: a },
  sideB: { players: sideB, points: b },
});

/** A closed session on a given Sunday. */
const session = (sunday: string, sets: SetRecord[], attendees = ALL): Session => ({
  id: `${sunday}T09:50:00Z`,
  label: `Sunday ${sunday}`,
  playersOnCourt: 6,
  attendees,
  lineups: [],
  sets,
  closedAt: `${sunday}T12:00:00Z`,
});

const db = (sessions: Session[], ids = ALL): Db => ({
  schemaVersion: 1,
  players: pool(ids),
  sessions,
});

const runFor = (d: Db, id: PlayerId) => derivePlayedWeeks(d).get(id) ?? [];

describe("the week a date falls in", () => {
  it("is the Monday before a Sunday session, not the Sunday", () => {
    // Sun 29 Nov 2026 belongs to the week beginning Mon 23 Nov.
    expect(weekStartOf("2026-11-29T10:00:00Z")).toBe("2026-11-23");
  });

  it("maps a Monday to itself", () => {
    expect(weekStartOf("2026-11-23T10:00:00Z")).toBe("2026-11-23");
  });

  it("keeps a Saturday and the Sunday after it in the same week", () => {
    expect(weekStartOf("2026-11-28T10:00:00Z")).toBe(weekStartOf("2026-11-29T10:00:00Z"));
  });

  it("crosses a month boundary without moving the week", () => {
    // Sun 6 Dec 2026 belongs to the week beginning Mon 30 Nov.
    expect(weekStartOf("2026-12-06T10:00:00Z")).toBe("2026-11-30");
  });
});

describe("a player's run of weeks", () => {
  it("has one entry per week played", () => {
    const d = db([session("2026-11-29", [set(25, 20), set(25, 22)])]);
    expect(runFor(d, "a1")).toEqual([
      {
        weekStart: "2026-11-23",
        sets: 2,
        won: 2,
        labels: ["Sunday 2026-11-29"],
        sessionIds: ["2026-11-29T09:50:00Z"],
      },
    ]);
  });

  it("carries the session behind each week, so a column can link to it", () => {
    const d = db([session("2026-11-29", [set(25, 20)]), session("2026-12-06", [set(25, 20)])]);
    expect(runFor(d, "a1").map((w) => w.sessionIds)).toEqual([
      ["2026-11-29T09:50:00Z"],
      ["2026-12-06T09:50:00Z"],
    ]);
  });

  it("carries both sessions when two fell in one week", () => {
    // The merged cell must not pretend it came from a single session.
    const d = db([session("2026-11-28", [set(25, 20)]), session("2026-11-29", [set(25, 20)])]);
    expect(runFor(d, "a1")[0]!.sessionIds).toEqual([
      "2026-11-28T09:50:00Z",
      "2026-11-29T09:50:00Z",
    ]);
  });

  it("names no session for a week away, because there is nothing to open", () => {
    // 29 Nov and 13 Dec sit in the weeks of 23 Nov and 7 Dec, so 30 Nov is the
    // one week off between them.
    const d = db([session("2026-11-29", [set(25, 20)]), session("2026-12-13", [set(25, 20)])]);
    const run = runFor(d, "a1");
    expect(run.map((w) => w.weekStart)).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    const away = run.filter((w) => w.sets === 0);
    expect(away).toHaveLength(1);
    expect(away[0]!.sessionIds).toEqual([]);
  });

  it("counts wins from the side the player was actually on", () => {
    const d = db([session("2026-11-29", [set(25, 20), set(18, 25)])]);
    expect(runFor(d, "a1")[0]).toMatchObject({ sets: 2, won: 1 });
    expect(runFor(d, "b1")[0]).toMatchObject({ sets: 2, won: 1 });
  });

  it("fills in the weeks between two sessions, so a gap is visible", () => {
    // 29 Nov and 20 Dec are three weeks apart: two empty weeks between them.
    const d = db([
      session("2026-11-29", [set(25, 20)]),
      session("2026-12-20", [set(25, 20)]),
    ]);
    const run = runFor(d, "a1");
    expect(run.map((w) => w.sets)).toEqual([1, 0, 0, 1]);
    expect(run.map((w) => w.weekStart)).toEqual([
      "2026-11-23",
      "2026-11-30",
      "2026-12-07",
      "2026-12-14",
    ]);
  });

  it("runs to the latest week in the log, not the player's last appearance", () => {
    // `away` plays the first week only; the run still reaches the third.
    const ids = [...ALL, "away"];
    const withAway = ["away", ...SIX_A.slice(1)];
    const d = db(
      [
        session("2026-11-29", [set(25, 20, withAway)], ids),
        session("2026-12-06", [set(25, 20)]),
        session("2026-12-13", [set(25, 20)]),
      ],
      ids,
    );
    const run = runFor(d, "away");
    expect(run).toHaveLength(3);
    expect(run.map((w) => w.sets)).toEqual([1, 0, 0]);
  });

  it("starts at the player's first set, not at the start of the log", () => {
    const ids = [...ALL, "late"];
    const withLate = ["late", ...SIX_A.slice(1)];
    const d = db(
      [session("2026-11-29", [set(25, 20)], ids), session("2026-12-06", [set(25, 20, withLate)], ids)],
      ids,
    );
    expect(runFor(d, "late").map((w) => w.weekStart)).toEqual(["2026-11-30"]);
  });

  it("merges two sessions in one calendar week into a single cell", () => {
    const d = db([
      session("2026-11-28", [set(25, 20)]), // Saturday practice run
      session("2026-11-29", [set(25, 20)]), // the Sunday slot
    ]);
    const run = runFor(d, "a1");
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ sets: 2, weekStart: "2026-11-23" });
    expect(run[0]!.labels).toHaveLength(2);
  });

  it("is empty for a player who has never been credited with a set", () => {
    const d = db([session("2026-11-29", [set(25, 20)], [...ALL, "bench"])], [...ALL, "bench"]);
    expect(runFor(d, "bench")).toEqual([]);
  });

  it("is empty when the log holds no sets at all", () => {
    const d = db([session("2026-11-29", [])]);
    expect(runFor(d, "a1")).toEqual([]);
  });

  it("uses a session still in progress, which has no closedAt yet", () => {
    const open = { ...session("2026-12-13", [set(25, 20)]), closedAt: null };
    const d = db([open]);
    expect(runFor(d, "a1")[0]).toMatchObject({ weekStart: "2026-12-07", sets: 1 });
  });

  it("does not depend on the log being in order", () => {
    const inOrder = db([session("2026-11-29", [set(25, 20)]), session("2026-12-13", [set(25, 20)])]);
    const reversed = db([session("2026-12-13", [set(25, 20)]), session("2026-11-29", [set(25, 20)])]);
    expect(runFor(reversed, "a1")).toEqual(runFor(inOrder, "a1"));
  });
});

describe("attendance from a run", () => {
  it("counts weeks turned up against weeks possible", () => {
    const d = db([session("2026-11-29", [set(25, 20)]), session("2026-12-20", [set(25, 20)])]);
    expect(attendanceOf(runFor(d, "a1"))).toEqual({ turnedUp: 2, weeks: 4 });
  });

  it("is zero of zero for a player who has not played", () => {
    expect(attendanceOf([])).toEqual({ turnedUp: 0, weeks: 0 });
  });
});
