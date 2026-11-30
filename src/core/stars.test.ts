import { describe, expect, it } from "vitest";
import { bandOf, MAX_STARS, starString } from "./stars.js";
import { DELTA_CAP, SEED_BY_STARS, STAR_THRESHOLDS } from "./constants.js";

describe("star bands", () => {
  it("puts every seed rating in the band it was assigned", () => {
    // The whole point of seeding at band centres (#9): what you assign is what
    // the player is shown.
    SEED_BY_STARS.forEach((seed, index) => {
      expect(bandOf(seed)).toBe(index + 1);
    });
  });

  it("places ratings on the published thresholds", () => {
    expect(bandOf(1274)).toBe(1);
    expect(bandOf(1275)).toBe(2);
    expect(bandOf(1424)).toBe(2);
    expect(bandOf(1425)).toBe(3);
    expect(bandOf(1724)).toBe(4);
    expect(bandOf(1725)).toBe(5);
  });

  it("is a pure function of the rating, with no state and no lag", () => {
    // ADR 0004. The old rule needed a BandState and could return a band the
    // rating was not in; there is deliberately no way to express that now.
    for (const rating of [900, 1274, 1275, 1400, 1550, 1574, 1575, 1599, 1600, 1800]) {
      expect(bandOf(rating)).toBe(bandOf(rating));
    }
    // The two ratings that used to disagree with their own zone: 1599 was
    // badged 3 because promotion needed 1600, and 1401 was badged 3 because
    // demotion needed 1400. Both now read as the zone they sit in.
    expect(bandOf(1599)).toBe(4);
    expect(bandOf(1401)).toBe(2);
  });

  it("never leaves the 1..MAX_STARS range", () => {
    expect(bandOf(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(bandOf(0)).toBe(1);
    expect(bandOf(99999)).toBe(MAX_STARS);
  });

  it("renders filled and hollow stars to MAX_STARS", () => {
    expect(starString(3)).toBe("★★★☆☆");
    expect(starString(5)).toBe("★★★★★");
  });
});

describe("what stops a star flickering, now that hysteresis is gone", () => {
  // This is load-bearing. With ADR 0004 there is no buffering left, so the
  // only protection against a band that changes every week is that a band is
  // much wider than the worst single move. If someone widens DELTA_CAP or
  // narrows a band, this is the test that should stop them.
  it("keeps every band at least twice the largest possible one-set move", () => {
    for (let i = 1; i < STAR_THRESHOLDS.length; i += 1) {
      const width = (STAR_THRESHOLDS[i] as number) - (STAR_THRESHOLDS[i - 1] as number);
      expect(width).toBeGreaterThanOrEqual(2 * DELTA_CAP);
    }
  });

  it("cannot cross a band on one set from the middle of that band", () => {
    const width = (STAR_THRESHOLDS[1] as number) - (STAR_THRESHOLDS[0] as number);
    const middle = (STAR_THRESHOLDS[0] as number) + width / 2;
    expect(bandOf(middle + DELTA_CAP)).toBe(bandOf(middle));
    expect(bandOf(middle - DELTA_CAP)).toBe(bandOf(middle));
  });
});
