import { distinctMates, mateCounts } from "./mates.js";
import { missingPlayers, onCourt } from "./rating.js";
import type { Db, PlayerId, RatingPoint, Session } from "./types.js";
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
 *
 * ## Why there is no upset badge
 *
 * "Giant killer" — won as the weaker side — was removed, and the reason is
 * worth keeping because it rules out a whole family of ideas.
 *
 * The balancer exists to make the sides even, and it is good at it. Across the
 * first real session the winning side's pre-set win probability was 0.54,
 * 0.61, 0.49, 0.57, 0.50 — every set a coin flip, strength gaps of 0 to 81
 * points. So "the weaker side won" was not recording an upset, it was
 * recording which way a 50/50 landed, and it fired on a fifth of all sets.
 *
 * Raising the bar does not fix it: there has never been a set whose winner was
 * even a 45% underdog, and there rarely will be. **Any underdog badge in this
 * app is either a coin flip or never awarded**, because the balancer's whole
 * job is to prevent the conditions it would need. Badges here reward
 * consistency, trajectory, variety — and, through the milestones, simply
 * turning up.
 *
 * Removing it also deleted the only rule that needed the ratings *as they
 * stood before each set*, and with it a prefix replay per set. Everything below
 * comes from one pass over the log plus the curves `replayAll` already emits.
 */

export const STREAK_TIERS = [5, 10, 15] as const;

/** A set won by this margin or more. Sets run to 25 win-by-two, so a 15-point
 *  margin cannot be reached by a close finish. Deliberately left at 15 even
 *  though no set has yet produced one: a rare trophy, not a regular award. */
export const DEMOLITION_MARGIN = 15;

/** Fewest sets in a session that can count as sweeping it. */
export const SWEEP_MIN_SETS = 3;

/** Rating above the hand-assigned seed that counts as having outgrown it. One
 *  full band wide, so it means "the organizer placed you a whole band too low".
 *  Compared against the *current* seed, so a reseeding re-settles this like
 *  everything else (ADR 0002). */
export const OUTGREW_SEED_MARGIN = 150;

/** Distinct team-mates that count as having played with the pool. Fixed rather
 *  than a share of the pool, because "played with 15 different people" is a
 *  thing a person can hold in their head. Worth revisiting if the pool grows
 *  much beyond twenty. */
export const WELL_TRAVELLED_MATES = 15;

/** Consecutive sessions attended that count as being a regular. These are
 *  consecutive sessions **in the record**, not consecutive Sundays — a week
 *  nobody booked does not break anyone's run. */
export const REGULAR_SESSIONS = 4;

/**
 * Milestones: sets played and sessions turned up for, in tiers.
 *
 * These are the badges a player earns **by showing up**, whatever the score.
 * Everything else here needs a win, a climb or a lucky draw, and the balancer
 * makes every set close to a coin flip — so a player near the bottom of the
 * table could go months with nothing to show for turning up every Sunday. A
 * milestone cannot be lost, cannot be won by anyone else, and has a visible
 * next step, which is the point: the profile says how far away it is.
 *
 * Sets are the *credited* sets (the curve), so a seventh player rotating in
 * counts. Sessions are *attendance*, like Regular, so a Sunday spent mostly
 * on the bench still counts as turning up. At roughly five or six sets a
 * session, 25 sets is about a month and a half of Sundays.
 */
export const SET_MILESTONES = [25, 50, 100] as const;
export const SESSION_MILESTONES = [10, 25, 50] as const;

/** Highest milestone reached, or 0 below the first. */
export const milestoneReached = (tiers: readonly number[], value: number): number =>
  tiers.filter((t) => value >= t).at(-1) ?? 0;

/** The next milestone and how far off it is, or null once the top is reached. */
export function nextMilestone(
  tiers: readonly number[],
  value: number,
): { target: number; toGo: number } | null {
  const target = tiers.find((t) => value < t);
  return target === undefined ? null : { target, toGo: target - value };
}

export type BadgeKind =
  | "clean-sweep"
  | "held-the-line"
  | "demolition"
  | "longest-streak"
  | "outgrew-seed"
  | "well-travelled"
  | "day-one"
  | "regular"
  | "sets-played"
  | "sessions-played";

export interface Badge {
  kind: BadgeKind;
  label: string;
  /** Which session earned it, for the ones that are a session's doing. */
  sessionId?: string;
  /** How many times over, for the ones that repeat. */
  count: number;
}

export interface PlayerAchievements {
  badges: Badge[];
  /** Consecutive won sets at the tail of the log. Only a loss breaks it. */
  streak: number;
  /** Longest such run ever. */
  longestStreak: number;
  /** Credited sets, ever. Drives the sets milestone and its "to go" line. */
  setsPlayed: number;
  /** Sessions attended, ever. Drives the sessions milestone. */
  sessionsAttended: number;
}

export type Achievements = Map<PlayerId, PlayerAchievements>;

/** 0 below the first tier, else 1, 2 or 3. Drives the 🔥 display. */
export const streakTier = (streak: number): number =>
  STREAK_TIERS.filter((t) => streak >= t).length;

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

/**
 * Longest run of consecutive sessions attended.
 *
 * Counted over the sessions that exist in the log, in order. A Sunday nobody
 * booked leaves no session, so it cannot break a run — which is the behaviour
 * we want: the badge is about turning up when there is volleyball, not about
 * the calendar.
 */
export function longestAttendanceRun(sessions: Session[], id: PlayerId): number {
  let best = 0;
  let run = 0;
  for (const session of sessions) {
    if (session.attendees.includes(id)) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 0;
    }
  }
  return best;
}

/** Derive every player's badges and streaks. One pass over the log. */
export function deriveAchievements(db: Db): Achievements {
  const { standings, histories } = replayAll(db);
  const out: Achievements = new Map(
    db.players.map((p) => [
      p.id,
      { badges: [], streak: 0, longestStreak: 0, setsPlayed: 0, sessionsAttended: 0 },
    ]),
  );

  const counts = new Map<PlayerId, Map<BadgeKind, number>>();
  const bump = (id: PlayerId, kind: BadgeKind): void => {
    const forPlayer = counts.get(id) ?? new Map<BadgeKind, number>();
    forPlayer.set(kind, (forPlayer.get(kind) ?? 0) + 1);
    counts.set(id, forPlayer);
  };

  /** Who has shared a side with whom. Derived once, in `mates.ts`, because the
   *  profile's connection map counts the same thing and two walks over the log
   *  computing one domain fact is two places for it to drift. */
  const ties = mateCounts(db);
  /** Players credited with a set in the earliest session in the record. */
  const dayOne = new Set<PlayerId>();

  db.sessions.forEach((session, sessionIndex) => {
    // Clean sweep is judged per player, not per side: a rebalance moves people
    // mid-session, so someone can switch teams and still win everything.
    const tally = new Map<PlayerId, { won: number; total: number }>();

    for (const set of session.sets) {
      const aWon = set.sideA.points > set.sideB.points;
      const aCourt = onCourt(set.sideA.players.length, session.playersOnCourt);
      const bCourt = onCourt(set.sideB.players.length, session.playersOnCourt);
      const margin = Math.abs(set.sideA.points - set.sideB.points);

      for (const [side, won, missing] of [
        [set.sideA, aWon, missingPlayers(aCourt, bCourt)],
        [set.sideB, !aWon, missingPlayers(bCourt, aCourt)],
      ] as const) {
        for (const id of side.players) {
          const seen = tally.get(id) ?? { won: 0, total: 0 };
          seen.total += 1;
          if (won) seen.won += 1;
          tally.set(id, seen);

          if (sessionIndex === 0) dayOne.add(id);
          if (won && missing > 0) bump(id, "held-the-line");
          if (won && margin >= DEMOLITION_MARGIN) bump(id, "demolition");
        }
      }
    }

    if (session.sets.length >= SWEEP_MIN_SETS) {
      for (const [id, seen] of tally) {
        if (seen.total >= SWEEP_MIN_SETS && seen.won === seen.total) {
          out.get(id)?.badges.push({
            kind: "clean-sweep",
            label: "Clean sweep",
            sessionId: session.id,
            count: 1,
          });
        }
      }
    }
  });

  for (const player of db.players) {
    const entry = out.get(player.id);
    if (!entry) continue;
    const curve = histories.get(player.id) ?? [];

    entry.streak = currentStreak(curve);
    entry.longestStreak = longestStreak(curve);

    for (const kind of ["held-the-line", "demolition"] as const) {
      const count = counts.get(player.id)?.get(kind) ?? 0;
      if (count > 0) {
        entry.badges.push({
          kind,
          label: kind === "held-the-line" ? "Held the line" : "Demolition",
          count,
        });
      }
    }

    if (entry.longestStreak >= STREAK_TIERS[0]) {
      entry.badges.push({
        kind: "longest-streak",
        label: `Longest streak ${String(entry.longestStreak)}`,
        count: entry.longestStreak,
      });
    }

    // Trajectory and identity badges. All need the player to have played.
    if (curve.length > 0) {
      const rating = standings.get(player.id)?.rating ?? player.seedRating;
      if (rating - player.seedRating >= OUTGREW_SEED_MARGIN) {
        entry.badges.push({ kind: "outgrew-seed", label: "Outgrew your seeding", count: 1 });
      }

      const mateCount = distinctMates(ties, player.id).size;
      if (mateCount >= WELL_TRAVELLED_MATES) {
        entry.badges.push({
          kind: "well-travelled",
          label: `Well travelled ${String(mateCount)}`,
          count: mateCount,
        });
      }

      if (dayOne.has(player.id)) {
        entry.badges.push({ kind: "day-one", label: "Day one", count: 1 });
      }
    }

    const run = longestAttendanceRun(db.sessions, player.id);
    if (run >= REGULAR_SESSIONS) {
      entry.badges.push({
        kind: "regular",
        label: `Regular ${String(run)} in a row`,
        count: run,
      });
    }

    entry.setsPlayed = curve.length;
    entry.sessionsAttended = db.sessions.filter((s) => s.attendees.includes(player.id)).length;

    const setTier = milestoneReached(SET_MILESTONES, entry.setsPlayed);
    if (setTier > 0) {
      entry.badges.push({ kind: "sets-played", label: `${String(setTier)} sets`, count: setTier });
    }
    const sessionTier = milestoneReached(SESSION_MILESTONES, entry.sessionsAttended);
    if (sessionTier > 0) {
      entry.badges.push({
        kind: "sessions-played",
        label: `${String(sessionTier)} sessions`,
        count: sessionTier,
      });
    }
  }

  return out;
}
