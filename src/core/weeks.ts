import type { Db, PlayerId } from "./types.js";

/**
 * A player's sets, week by week.
 *
 * The pool books one slot a week, so a week is the natural grain: a cell per
 * week says "turned up, played this much" where a cell per day would be 86%
 * empty. Derived from the set log and never stored (ADR 0002).
 *
 * ## Weeks, not sessions
 *
 * The run is **dense** — every week between the first one a player appears in
 * and the latest week in the whole log gets an entry, including the ones they
 * were away for. A sparse list of the sessions someone attended cannot show an
 * absence, and the absences are half of what this chart is for.
 *
 * It ends at the latest week in the *log* rather than the player's own last
 * appearance, so somebody who stopped coming in October shows two months of
 * empty weeks rather than a chart that quietly stops. A player who has never
 * been credited with a set gets an empty run.
 *
 * Weeks are keyed by the **Monday** of the ISO week in UTC. Two sessions in one
 * calendar week therefore merge into one cell, which is what should happen: a
 * Saturday practice run and the Sunday slot are one week of volleyball, not
 * two. UTC throughout, so a clock change cannot move a session into the week
 * next door.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Monday of the ISO week containing `iso`, UTC, as `YYYY-MM-DD`. */
export function weekStartOf(iso: string): string {
  const date = new Date(iso);
  const day = date.getUTCDay(); // 0 = Sunday
  const backToMonday = day === 0 ? 6 : day - 1;
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - backToMonday * DAY_MS;
  return new Date(monday).toISOString().slice(0, 10);
}

export interface PlayedWeek {
  /** Monday of the ISO week, UTC, `YYYY-MM-DD`. */
  weekStart: string;
  /** Sets credited this week. 0 means the player was away. */
  sets: number;
  /** How many of those were won. */
  won: number;
  /** Labels of the sessions this week, for the tooltip. Empty when away. */
  labels: string[];
  /**
   * Ids of the sessions this week, in the order they appear in the log, so the
   * chart can link a column to the session behind it. Empty when away.
   *
   * A list rather than one id because two sessions can fall in one week — a
   * Saturday practice run and the Sunday slot — and a cell that merged them
   * must not pretend it came from a single session.
   */
  sessionIds: string[];
}

/** When a session happened. Closed sessions carry the time they were closed;
 *  one still in progress has only the id it was created with. */
const dateOf = (session: Db["sessions"][number]): string => session.closedAt ?? session.id;

/** Every player's dense run of weeks, oldest first. */
export function derivePlayedWeeks(db: Db): Map<PlayerId, PlayedWeek[]> {
  interface Cell {
    sets: number;
    won: number;
    labels: Set<string>;
    sessionIds: Set<string>;
  }
  const byPlayer = new Map<PlayerId, Map<string, Cell>>();

  for (const session of db.sessions) {
    const week = weekStartOf(dateOf(session));
    for (const set of session.sets) {
      const aWon = set.sideA.points > set.sideB.points;
      for (const [side, won] of [
        [set.sideA.players, aWon],
        [set.sideB.players, !aWon],
      ] as const) {
        for (const id of side) {
          const weeks = byPlayer.get(id) ?? new Map<string, Cell>();
          const cell =
            weeks.get(week) ??
            { sets: 0, won: 0, labels: new Set<string>(), sessionIds: new Set<string>() };
          cell.sets += 1;
          if (won) cell.won += 1;
          cell.labels.add(session.label);
          cell.sessionIds.add(session.id);
          weeks.set(week, cell);
          byPlayer.set(id, weeks);
        }
      }
    }
  }

  // The right-hand end of every run: the latest week anything was played in.
  // Taken from the maximum date rather than the last element, so the run does
  // not depend on the log happening to be in order.
  const weekStarts = db.sessions.filter((s) => s.sets.length > 0).map((s) => weekStartOf(dateOf(s)));
  const latest = weekStarts.length > 0 ? weekStarts.reduce((a, b) => (a > b ? a : b)) : null;

  const out = new Map<PlayerId, PlayedWeek[]>();
  for (const player of db.players) {
    const weeks = byPlayer.get(player.id);
    if (!weeks || weeks.size === 0 || latest === null) {
      out.set(player.id, []);
      continue;
    }
    const first = [...weeks.keys()].reduce((a, b) => (a < b ? a : b));
    const run: PlayedWeek[] = [];
    for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${latest}T00:00:00Z`); t += WEEK_MS) {
      const weekStart = new Date(t).toISOString().slice(0, 10);
      const cell = weeks.get(weekStart);
      run.push({
        weekStart,
        sets: cell?.sets ?? 0,
        won: cell?.won ?? 0,
        labels: cell ? [...cell.labels] : [],
        sessionIds: cell ? [...cell.sessionIds] : [],
      });
    }
    out.set(player.id, run);
  }
  return out;
}

/** Weeks present out of weeks possible, for the caption. */
export function attendanceOf(run: PlayedWeek[]): { turnedUp: number; weeks: number } {
  return { turnedUp: run.filter((w) => w.sets > 0).length, weeks: run.length };
}
