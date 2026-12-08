/**
 * When two spellings of a name are the same person.
 *
 * Names arrive typed by players into the Registration and by the organizer
 * into a paste, on phones with and without a Polish keyboard. So "Paweł",
 * "pawel" and "Pawel  " are one person, and the pool must never grow a second
 * player for them. That is as far as automatic matching goes: anything looser
 * (first name only, a typo) could merge two real people, so it only raises a
 * question for the organizer (`lookalikeOf`), never a match.
 */

import type { Player } from "./types.js";

/** Letters that are not a base letter plus an accent, so NFD leaves them alone. */
const UNACCENTED: Record<string, string> = { ł: "l", đ: "d", ø: "o", ß: "ss", æ: "ae", œ: "oe", ı: "i" };

/** The comparison key of a name: case, spacing and diacritics ignored. */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[łđøßæœı]/g, (letter) => UNACCENTED[letter] ?? letter)
    .trim()
    .replace(/\s+/g, " ");
}

/** Edit distance, bounded: stops counting once it is past `limit`. */
export function editDistance(a: string, b: string, limit = Infinity): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, (previous[j - 1] as number) + cost);
      current.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length] as number;
}

/**
 * The pool player a name refers to, if any. Should the pool already hold two
 * players with one key, the active one wins, then the earlier one.
 */
export function playerNamed<P extends Pick<Player, "name" | "active">>(players: P[], name: string): P | undefined {
  const key = nameKey(name);
  const same = players.filter((p) => nameKey(p.name) === key);
  return same.find((p) => p.active) ?? same[0];
}

const firstWord = (key: string): string => key.split(" ")[0] ?? "";

/**
 * An existing name that a new one might be a misspelling or a shortening of:
 * the same first word ("Pawel K." and "Paweł Kowalski"), or two edits apart
 * ("Kasia" and "Kasai"). Only ever used to ask, never to merge.
 */
export function lookalikeOf(name: string, existing: string[]): string | null {
  const key = nameKey(name);
  for (const other of existing) {
    const otherKey = nameKey(other);
    if (otherKey === key) continue;
    if (firstWord(otherKey) === firstWord(key) || editDistance(otherKey, key, 2) <= 2) return other;
  }
  return null;
}
