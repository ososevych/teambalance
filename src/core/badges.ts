import { effectiveStrength, mean, missingPlayers, onCourt } from "./rating.js";
import type { Db, PlayerId, RatingPoint, Session, SetRecord, Standings } from "./types.js";
import { replayAll } from "./replay.js";

/**
 * Badges and streaks.
 *
 * Every one is a **pure function of the set log** — never stored, never awarded
 * by hand (ADR 0002, and premise 7 of the dashboard map). So a corrected score
 * re-settles the badges along with the ratings, and a badge invented in
 * February applies to a set played in October without a migration.
 *
 * The accepted cost of that rule: an achievement that never touched the log
 * ("brought the ball every week") cannot be represented here at all.
 */

export const STREAK_TIERS = [5, 10, 15] as const;

export interface Badge {
  kind: BadgeKind;
  label: string;
  /** Which session earned it, for the ones that are a session's doing. */
  sessionId?: string;
  /** How many times over, for the ones that repeat. */
  count: number;
}

export type BadgeKind =
  | "clean-sweep"
  | "giant-killer"
  | "held-the-line"
  | "demolition"
  | "longest-streak";

export interface PlayerAchievements {
  badges: Badge[];
  /** Consecutive won sets at the tail of the log. Only a loss breaks it. */
  streak: number;
  /** Longest such run ever. */
  longestStreak: number;
}

export type Achievements = Map<PlayerId, PlayerAchievements>;

/** 0 below the first tier, else 1, 2 or 3. Drives the 🔥 display. */
export const streakTier = (streak: number): number =>
  STREAK_TIERS.filter((t) => streak >= t).length;

/** A set won by this margin or more. Sets run to 25 win-by-two, so a 15-point
 *  margin cannot be reached by a close finish. */
const DEMOLITION_MARGIN = 15;

/** Fewest sets in a session that can count as sweeping it. */
const SWEEP_MIN_SETS = 3;

interface SetFacts {
  won: Set<PlayerId>;
  lost: Set<PlayerId>;
  /** Players who won while their side was the weaker one by effective strength. */
  upset: Set<PlayerId>;
  /** Players who won while short-handed. */
  heldTheLine: Set<PlayerId>;
  /** Players who won by DEMOLITION_MARGIN or more. */
  demolished: Set<PlayerId>;
}

/**
 * What one set did, judged against the ratings as they stood *before* it.
 *
 * Giant-killer needs the pre-set state, which is why this takes a standings
 * snapshot rather than reading the final one: an upset is only an upset
 * relative to what was known at the time.
 */
function factsFor(session: Session, set: SetRecord, before: Standings): SetFacts {
  const aOnCourt = onCourt(set.sideA.players.length, session.playersOnCourt);
  const bOnCourt = onCourt(set.sideB.players.length, session.playersOnCourt);
  const aMissing = missingPlayers(aOnCourt, bOnCourt);
  const bMissing = missingPlayers(bOnCourt, aOnCourt);

  const ratingOf = (id: PlayerId): number => before.get(id)?.rating ?? 1500;
  const aStrength = effectiveStrength(mean(set.sideA.players.map(ratingOf)), aMissing);
  const bStrength = effectiveStrength(mean(set.sideB.players.map(ratingOf)), bMissing);

  const aWon = set.sideA.points > set.sideB.points;
  const winner = aWon ? set.sideA : set.sideB;
  const loser = aWon ? set.sideB : set.sideA;
  const winnerStrength = aWon ? aStrength : bStrength;
  const loserStrength = aWon ? bStrength : aStrength;
  const winnerMissing = aWon ? aMissing : bMissing;
  const margin = winner.points - loser.points;

  return {
    won: new Set(winner.players),
    lost: new Set(loser.players),
    upset: winnerStrength < loserStrength ? new Set(winner.players) : new Set(),
    heldTheLine: winnerMissing > 0 ? new Set(winner.players) : new Set(),
    demolished: margin >= DEMOLITION_MARGIN ? new Set(winner.players) : new Set(),
  };
}

const LABELS: Record<BadgeKind, string> = {
  "clean-sweep": "Clean sweep",
  "giant-killer": "Giant killer",
  "held-the-line": "Held the line",
  demolition: "Demolition",
  "longest-streak": "Longest streak",
};

/**
 * Derive every player's badges and streaks.
 *
 * Walks the log once per set, carrying a standings snapshot forward so that
 * giant-killer can be judged against the ratings of the moment. The rating
 * curve itself comes from `replayAll`, so there is exactly one implementation
 * of how a rating moves.
 */
export function deriveAchievements(db: Db): Achievements {
  const { histories } = replayAll(db);
  const out: Achievements = new Map(
    db.players.map((p) => [p.id, { badges: [], streak: 0, longestStreak: 0 }]),
  );

  const counts = new Map<PlayerId, Map<BadgeKind, number>>();
  const bump = (id: PlayerId, kind: BadgeKind): void => {
    const forPlayer = counts.get(id) ?? new Map<BadgeKind, number>();
    forPlayer.set(kind, (forPlayer.get(kind) ?? 0) + 1);
    counts.set(id, forPlayer);
  };

  // Per-set badges need the pre-set ratings, so rebuild them session by session
  // from the prefix of the log. Cost is a few hundred sets; see ADR 0002.
  for (let s = 0; s < db.sessions.length; s += 1) {
    const session = db.sessions[s] as Session;
    for (let i = 0; i < session.sets.length; i += 1) {
      const prefix: Db = {
        ...db,
        sessions: [
          ...db.sessions.slice(0, s),
          { ...session, sets: session.sets.slice(0, i) },
        ],
      };
      const before = replayAll(prefix).standings;
      const facts = factsFor(session, session.sets[i] as SetRecord, before);
      for (const id of facts.upset) bump(id, "giant-killer");
      for (const id of facts.heldTheLine) bump(id, "held-the-line");
      for (const id of facts.demolished) bump(id, "demolition");
    }

    // Clean sweep: every set of the session won, over a session long enough to
    // mean something. Judged per player, since rosters change on a rebalance.
    if (session.sets.length >= SWEEP_MIN_SETS) {
      const played = new Map<PlayerId, { won: number; total: number }>();
      for (const set of session.sets) {
        const aWon = set.sideA.points > set.sideB.points;
        for (const [side, win] of [
          [set.sideA, aWon],
          [set.sideB, !aWon],
        ] as const) {
          for (const id of side.players) {
            const tally = played.get(id) ?? { won: 0, total: 0 };
            tally.total += 1;
            if (win) tally.won += 1;
            played.set(id, tally);
          }
        }
      }
      for (const [id, tally] of played) {
        if (tally.total >= SWEEP_MIN_SETS && tally.won === tally.total) {
          const entry = out.get(id);
          entry?.badges.push({
            kind: "clean-sweep",
            label: LABELS["clean-sweep"],
            sessionId: session.id,
            count: 1,
          });
        }
      }
    }
  }

  for (const [id, entry] of out) {
    const curve = histories.get(id) ?? [];
    entry.streak = currentStreak(curve);
    entry.longestStreak = longestStreak(curve);

    for (const kind of ["giant-killer", "held-the-line", "demolition"] as const) {
      const count = counts.get(id)?.get(kind) ?? 0;
      if (count > 0) entry.badges.push({ kind, label: LABELS[kind], count });
    }
    if (entry.longestStreak >= STREAK_TIERS[0]) {
      entry.badges.push({
        kind: "longest-streak",
        label: `${LABELS["longest-streak"]} ${String(entry.longestStreak)}`,
        count: entry.longestStreak,
      });
    }
  }

  return out;
}

/**
 * Consecutive won sets at the tail.
 *
 * Only a loss breaks a streak. Missing a session does not, which is why this
 * walks the player's own curve rather than the session list — a player who
 * skips three Sundays and wins again continues the run.
 */
export function currentStreak(curve: RatingPoint[]): number {
  let streak = 0;
  for (let i = curve.length - 1; i >= 0; i -= 1) {
    if (!(curve[i] as RatingPoint).won) break;
    streak += 1;
  }
  return streak;
}

export function longestStreak(curve: RatingPoint[]): number {
  let best = 0;
  let run = 0;
  for (const point of curve) {
    run = point.won ? run + 1 : 0;
    if (run > best) best = run;
  }
  return best;
}
