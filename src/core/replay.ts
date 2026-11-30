import type {
  Db,
  Histories,
  PlayerId,
  ReplayResult,
  Session,
  SetRecord,
  Standings,
} from "./types.js";
import {
  effectiveStrength,
  expectedScore,
  marginMultiplier,
  mean,
  missingPlayers,
  onCourt,
  ratingDelta,
} from "./rating.js";
import { bandOf } from "./stars.js";

/**
 * Replay the whole set log to derive every rating, counter, band and curve.
 *
 * The log is the source of truth and nothing here is stored (ADR 0002): a
 * corrected score re-settles the history, and H can be recalibrated with the
 * past re-rating itself. A season is a few hundred sets, so cost is irrelevant.
 *
 * Order matters and comes from position in the arrays, never from timestamps.
 *
 * **Standings and curves come from one traversal.** Two passes that could
 * disagree would be a bug nobody notices until the chart contradicts the
 * ladder, so `replayAll` is the real function and `replay` is a view of it.
 *
 * Since ADR 0004 a band is simply `bandOf(rating)`, so there is no session
 * boundary to evaluate and no state to carry across one. An open session's
 * sets move ratings and bands exactly like a closed session's.
 */
export function replayAll(db: Db): ReplayResult {
  const standings: Standings = new Map(
    db.players.map((p) => [
      p.id,
      { rating: p.seedRating, setsPlayed: 0, stars: bandOf(p.seedRating) },
    ]),
  );
  const histories: Histories = new Map(db.players.map((p) => [p.id, []]));

  for (const session of db.sessions) {
    session.sets.forEach((set, setIndex) => {
      applySet(standings, histories, session, set, setIndex);
    });
  }

  return { standings, histories };
}

/** Standings only, for the many callers that never wanted the curve. */
export const replay = (db: Db): Standings => replayAll(db).standings;

/** Curves only. */
export const replayHistories = (db: Db): Histories => replayAll(db).histories;

function get(standings: Standings, id: PlayerId) {
  const s = standings.get(id);
  if (!s) throw new Error(`replay: set references unknown player "${id}"`);
  return s;
}

function applySet(
  standings: Standings,
  histories: Histories,
  session: Session,
  set: SetRecord,
  setIndex: number,
): void {
  const a = set.sideA;
  const b = set.sideB;
  const aOnCourt = onCourt(a.players.length, session.playersOnCourt);
  const bOnCourt = onCourt(b.players.length, session.playersOnCourt);

  const aStrength = effectiveStrength(
    mean(a.players.map((id) => get(standings, id).rating)),
    missingPlayers(aOnCourt, bOnCourt),
  );
  const bStrength = effectiveStrength(
    mean(b.players.map((id) => get(standings, id).rating)),
    missingPlayers(bOnCourt, aOnCourt),
  );

  const m = marginMultiplier(a.points - b.points);
  const expectedA = expectedScore(aStrength, bStrength);

  // Read every rating before writing any, so players on the same side are all
  // rated against the same pre-set state.
  const sides = [
    { players: a.players, actual: (a.points > b.points ? 1 : 0) as 0 | 1, expected: expectedA },
    { players: b.players, actual: (b.points > a.points ? 1 : 0) as 0 | 1, expected: 1 - expectedA },
  ];

  const deltas = new Map<PlayerId, number>();
  const won = new Map<PlayerId, boolean>();
  for (const side of sides) {
    for (const id of side.players) {
      const st = get(standings, id);
      won.set(id, side.actual === 1);
      deltas.set(
        id,
        ratingDelta({
          setsPlayedBefore: st.setsPlayed,
          marginMultiplier: m,
          actualScore: side.actual,
          expectedScore: side.expected,
        }),
      );
    }
  }

  for (const [id, delta] of deltas) {
    const st = get(standings, id);
    const before = st.rating;
    st.rating = Math.round(st.rating + delta);
    st.setsPlayed += 1;
    st.stars = bandOf(st.rating);

    histories.get(id)?.push({
      sessionId: session.id,
      sessionLabel: session.label,
      setIndex,
      rating: st.rating,
      // The rounded move, so the curve's steps sum to the rating exactly.
      delta: st.rating - before,
      stars: st.stars,
      won: won.get(id) === true,
    });
  }
}
