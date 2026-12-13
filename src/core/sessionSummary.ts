import { deriveAchievements, type Badge } from "./badges.js";
import { replayAll } from "./replay.js";
import { bandOf } from "./stars.js";
import type { Db, PlayerId, RatingPoint } from "./types.js";

/**
 * What one session did: who took it, what it moved for everyone who played, and
 * which badges landed that evening.
 *
 * Derived by replaying the log like everything else (ADR 0002). Nothing here is
 * stored, so a mistyped score — once fixed — re-settles who took the session and
 * which badges it awarded, exactly as it re-settles the ratings.
 *
 * ## Why the whole log, and why only once
 *
 * The per-player figures need no extra replay at all: a curve point already
 * records the rating *after* a set and the move that produced it, so
 * `rating - delta` is the rating going in. Reading the curve is therefore the
 * same arithmetic the ratings themselves came from, and cannot disagree with
 * them.
 *
 * Badges are different. "New tonight" is not a property of a session — a badge
 * is a function of the log *up to* a point, so the only honest way to ask what
 * a session awarded is to derive the badges at both of its boundaries and take
 * the difference. That is why this walks every prefix of the log, and why it
 * does so **once for the whole document** rather than per session view: a
 * profile and a session page would otherwise each pay for it, and the page is
 * opened far more often than the data changes.
 *
 * The cost is quadratic in sessions and linear in sets, which is nothing at
 * this size — a season is a few hundred sets (ADR 0002). Worth revisiting if
 * the log ever reaches thousands.
 */

/** One player's evening. Only players actually credited with a set appear. */
export interface PlayerSessionLine {
  id: PlayerId;
  name: string;
  /** Sets credited to this player in this session. */
  setsPlayed: number;
  setsWon: number;
  /** Rating going into the session, and coming out of it. */
  ratingBefore: number;
  ratingAfter: number;
  /** `ratingAfter - ratingBefore`. Signed. */
  delta: number;
  starsBefore: number;
  starsAfter: number;
  /**
   * Won or lost per set, indexed by the set's position in the session, with
   * `null` where the player was not on court.
   *
   * Indexed by set rather than packed, because anything drawing this as a row
   * of blocks needs the columns to line up across players — a packed array
   * silently slides a late arrival's results one set to the left.
   */
  resultBySet: (boolean | null)[];
  /** Badges this session awarded them. Empty for most players, most weeks. */
  newBadges: Badge[];
}

export interface SessionSummary {
  sessionId: string;
  /**
   * Who won the most sets. Ties are broken by the bigger rating move, then by
   * name — never left arbitrary, because "best player" is the one thing on the
   * page that names a person, and an order that wobbles between reloads would
   * be read as the app changing its mind.
   */
  best: PlayerSessionLine | null;
  /** Anyone who won just as many sets as `best` did. Usually empty. */
  tiedWithBest: PlayerSessionLine[];
  /** Everyone who played, biggest gain first. Drives the bar chart. */
  lines: PlayerSessionLine[];
  /** Largest move in either direction, so bars can be scaled to the evening. */
  widestMove: number;
  /** Who changed band, for the line under the chart. */
  bandUp: PlayerSessionLine[];
  bandDown: PlayerSessionLine[];
  /** Whether anything was awarded at all, so the section can be dropped. */
  anyNewBadges: boolean;
}

/** Identity of a badge for diffing: a changed label or count is a new award. */
const badgeKey = (badge: Badge): string =>
  `${badge.kind}|${badge.label}|${String(badge.count)}|${badge.sessionId ?? ""}`;

/**
 * Every session's summary, keyed by session id.
 *
 * One traversal of the log's prefixes. Call it once per loaded document.
 */
export function deriveSessionSummaries(db: Db): Map<string, SessionSummary> {
  const { histories } = replayAll(db);
  const nameOf = new Map(db.players.map((player) => [player.id, player.name]));

  // A player's curve points, bucketed by the session that produced them. One
  // pass, so a session view never scans a whole curve looking for its own sets.
  const pointsBySession = new Map<string, Map<PlayerId, RatingPoint[]>>();
  for (const session of db.sessions) pointsBySession.set(session.id, new Map());
  for (const [id, curve] of histories) {
    for (const point of curve) {
      const bucket = pointsBySession.get(point.sessionId);
      if (!bucket) continue;
      const mine = bucket.get(id);
      if (mine) mine.push(point);
      else bucket.set(id, [point]);
    }
  }

  const summaries = new Map<string, SessionSummary>();
  let before = badgesByPlayer(db, 0);

  db.sessions.forEach((session, index) => {
    const after = badgesByPlayer(db, index + 1);
    const played = pointsBySession.get(session.id) ?? new Map<PlayerId, RatingPoint[]>();

    const lines: PlayerSessionLine[] = [...played].map(([id, points]) => {
      const first = points[0] as RatingPoint;
      const last = points[points.length - 1] as RatingPoint;
      const ratingBefore = first.rating - first.delta;
      const had = new Set((before.get(id) ?? []).map(badgeKey));
      const resultBySet: (boolean | null)[] = Array.from(
        { length: session.sets.length },
        () => null,
      );
      for (const point of points) resultBySet[point.setIndex] = point.won;
      return {
        id,
        name: nameOf.get(id) ?? id,
        setsPlayed: points.length,
        setsWon: points.filter((point) => point.won).length,
        ratingBefore,
        ratingAfter: last.rating,
        delta: last.rating - ratingBefore,
        resultBySet,
        // The band going in is a function of the rating going in, like every
        // other band (ADR 0004) — never carried over from a stored value.
        starsBefore: bandOf(ratingBefore),
        starsAfter: last.stars,
        newBadges: (after.get(id) ?? []).filter((badge) => !had.has(badgeKey(badge))),
      };
    });

    lines.sort((a, b) => b.delta - a.delta || a.name.localeCompare(b.name));

    const mostWon = lines.reduce((top, line) => Math.max(top, line.setsWon), 0);
    const leaders = lines
      .filter((line) => line.setsWon === mostWon && mostWon > 0)
      .sort((a, b) => b.setsWon - a.setsWon || b.delta - a.delta || a.name.localeCompare(b.name));

    summaries.set(session.id, {
      sessionId: session.id,
      best: leaders[0] ?? null,
      tiedWithBest: leaders.slice(1),
      lines,
      widestMove: lines.reduce((widest, line) => Math.max(widest, Math.abs(line.delta)), 0),
      bandUp: lines.filter((line) => line.starsAfter > line.starsBefore),
      bandDown: lines.filter((line) => line.starsAfter < line.starsBefore),
      anyNewBadges: lines.some((line) => line.newBadges.length > 0),
    });

    before = after;
  });

  return summaries;
}

/** Every player's badges as of the first `count` sessions. */
function badgesByPlayer(db: Db, count: number): Map<PlayerId, Badge[]> {
  const achievements = deriveAchievements({ ...db, sessions: db.sessions.slice(0, count) });
  return new Map([...achievements].map(([id, player]) => [id, player.badges]));
}
