import { STAR_THRESHOLDS } from "./constants.js";

/**
 * Star bands.
 *
 * A band is a **pure function of the current rating** and nothing else: no
 * hysteresis, no demotion lag, no state carried across session boundaries
 * (ADR 0004). The zone a player's rating sits in is the band they are shown,
 * always, which is what lets the public rating chart draw the bands as zones
 * behind the curve without the badge ever contradicting the line.
 *
 * The previous version buffered band changes with a 25-point hysteresis and a
 * one-session demotion lag. Both were retired: they existed to stabilise a
 * coarse signal that was the *only* thing a player saw, and the rating is now
 * public. They also combined into a defect — demotion only qualified 25 below
 * the floor and the pending counter reset on any non-qualifying session, so a
 * player oscillating inside that 25-point band never demoted at all.
 *
 * Flicker near a threshold is still bounded, and not by anything here: a band
 * is at least 150 wide and `DELTA_CAP` limits one set to 50, so a single set
 * can never move a player more than a third of a band. `stars.test.ts` pins
 * that relationship, and it is now the only thing standing between the pool
 * and a star that changes every week.
 */

export const MIN_STARS = 1;
export const MAX_STARS = STAR_THRESHOLDS.length + 1;

/** The band a rating falls in. The whole of the band rule. */
export const bandOf = (rating: number): number =>
  MIN_STARS + STAR_THRESHOLDS.filter((t) => rating >= t).length;

/** Display helper: filled and hollow stars to MAX_STARS. */
export const starString = (stars: number): string =>
  "★".repeat(stars) + "☆".repeat(MAX_STARS - stars);
