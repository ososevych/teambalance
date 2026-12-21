import type { Db, PlayerId } from "./types.js";

/**
 * Who each player plays with.
 *
 * A **mate** is someone credited with the same set on the same side. Counted
 * from the set records rather than the lineups, so a lineup that was planned
 * and never played counts for nothing — the same source replay uses, for the
 * same reason (#7).
 *
 * Like every other derived number here this is a **pure function of the set
 * log** and never stored (ADR 0002), so a corrected roster re-settles it along
 * with the ratings.
 *
 * ## Why opponents are not counted
 *
 * Only shared *sides* are counted, not shared sets. "Who you play against" is
 * a different and arguably more interesting question — a rating is inferred
 * from results, so a well-connected opponent graph is what pins each player's
 * number down — but it is not the question the profile asks, and mixing the two
 * into one "connection" number would make a strong tie ambiguous between "we
 * are always together" and "we are always opposed". Opponent counts would be a
 * second derivation alongside this one, not a change to it.
 */

/** Closest mates a profile shows. Ten is about as many as can be labelled in a
 *  map without the names colliding; a phone shows fewer still. */
export const MATES_SHOWN = 10;

/** One player's share of another's sets, and how often they win together. */
export interface MateTie {
  id: PlayerId;
  /** Sets the two were credited with on the same side. */
  together: number;
  /**
   * `together` as a share of the *subject's* sets, 0..1.
   *
   * Deliberately asymmetric: a newcomer who played their only session with you
   * reads as a large share of their sets and a small share of yours, and both
   * statements are true. The profile always shows the subject's side of it.
   */
  share: number;
  /** Sets the two won while sharing a side. */
  won: number;
  /** `won / together`, 0..1 (0 when `together === 0`). */
  winRate: number;
}

/** Unordered pair key. Exported so a caller reading the map back agrees with
 *  the one that wrote it. */
export const pairKey = (a: PlayerId, b: PlayerId): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Every pair who have shared a side, and how many sets.
 *
 * Keyed by the unordered pair, so a tie is stored once rather than twice.
 * `tiesFor` turns it into one player's view.
 */
export function mateCounts(db: Db): Map<string, number> {
  const counts = new Map<string, number>();
  for (const session of db.sessions) {
    for (const set of session.sets) {
      for (const side of [set.sideA.players, set.sideB.players]) {
        for (let i = 0; i < side.length; i += 1) {
          for (let j = i + 1; j < side.length; j += 1) {
            const key = pairKey(side[i] as PlayerId, side[j] as PlayerId);
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
        }
      }
    }
  }
  return counts;
}

/**
 * Every pair who have won a set on the same side, and how many sets they won
 * together. Pure function of the set log, keyed by `pairKey`.
 */
export function mateWins(db: Db): Map<string, number> {
  const wins = new Map<string, number>();
  for (const session of db.sessions) {
    for (const set of session.sets) {
      if (set.sideA.points === set.sideB.points) continue;
      const winningSide = set.sideA.points > set.sideB.points ? set.sideA.players : set.sideB.players;
      for (let i = 0; i < winningSide.length; i += 1) {
        for (let j = i + 1; j < winningSide.length; j += 1) {
          const key = pairKey(winningSide[i] as PlayerId, winningSide[j] as PlayerId);
          wins.set(key, (wins.get(key) ?? 0) + 1);
        }
      }
    }
  }
  return wins;
}

/** Everyone a player has ever shared a side with. What "Well travelled" counts. */
export function distinctMates(counts: Map<string, number>, id: PlayerId): Set<PlayerId> {
  const out = new Set<PlayerId>();
  for (const key of counts.keys()) {
    const [a, b] = key.split("|") as [PlayerId, PlayerId];
    if (a === id) out.add(b);
    else if (b === id) out.add(a);
  }
  return out;
}

/**
 * One player's ties, strongest first.
 *
 * Ties on `together` are broken by player id rather than left to the engine's
 * sort, so the same log always produces the same order — a map that reshuffles
 * its equal-weight mates between two reads would look like it meant something.
 */
export function tiesFor(
  counts: Map<string, number>,
  id: PlayerId,
  setsPlayed: number,
  wins?: Map<string, number>,
): MateTie[] {
  const ties: MateTie[] = [];
  for (const [key, together] of counts) {
    const [a, b] = key.split("|") as [PlayerId, PlayerId];
    const other = a === id ? b : b === id ? a : null;
    if (other === null) continue;
    const won = wins?.get(key) ?? 0;
    ties.push({
      id: other,
      together,
      share: setsPlayed > 0 ? together / setsPlayed : 0,
      won,
      winRate: together > 0 ? won / together : 0,
    });
  }
  return ties.sort((p, q) => q.together - p.together || p.id.localeCompare(q.id));
}

/**
 * Ties *between* a given group of players, as a share of `setsPlayed`.
 *
 * This is what makes a clique visible. A subject's own tie list says how close
 * each mate is to them, which is not the same question as whether those mates
 * play with each other: three people who are each close to the subject might
 * be one inseparable trio or three unrelated spokes, and the subject's ties
 * cannot tell those apart. Only the pairings among the mates can.
 */
export function tiesAmong(
  counts: Map<string, number>,
  ids: PlayerId[],
  setsPlayed: number,
): Map<string, number> {
  const out = new Map<string, number>();
  if (setsPlayed <= 0) return out;
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const key = pairKey(ids[i] as PlayerId, ids[j] as PlayerId);
      const together = counts.get(key);
      if (together !== undefined && together > 0) out.set(key, together / setsPlayed);
    }
  }
  return out;
}
