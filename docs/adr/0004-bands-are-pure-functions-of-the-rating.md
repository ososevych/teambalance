# Star bands are pure functions of the rating

A player's band is `bandOf(rating)` and nothing else. The 25-point hysteresis and the one-session demotion lag are removed, along with `demotionPending`, `BandState`, `evaluateBand`, and the session-boundary evaluation inside `replay()`.

Supersedes the stabilizer part of #6, which fixed both constants, and amends the first consequence of ADR 0002.

Two things forced it. The first was ADR 0003: once the exact rating is public and drawn as a curve against the bands as zones, a buffered band is visibly wrong. A point sitting well inside the 4-star zone beside a 3-star badge reads as a bug, and no footnote survives a phone held up in a noisy hall. The stabilizers existed to keep a *coarse, solitary* signal steady; the signal is neither coarse nor solitary any more.

The second was a defect found by prototyping the chart with the real machinery wired in (#31). The lag was specified as one session. It was not bounded at one session, or at all:

- demotion only *qualified* at or below `threshold − HYSTERESIS`, so ratings in the 25 points below a threshold never qualified;
- `demotionPending` **reset** on any evaluation that did not qualify.

So a player oscillating between 1550 and 1575 never reached two consecutive qualifying sessions and kept a band they had permanently left. The rule granted a one-week grace to players who fell decisively and an indefinite reprieve to players who hovered — exactly backwards, since hovering is the case where the band is most wrong.

## Consequences

- **ADR 0002's first consequence no longer applies.** It warns that bands must be replayed at every session boundary in order, calls that the most likely bug in the codebase, and asks for a dedicated test. That hazard is gone: there is no state to carry across a boundary, so a band cannot be got wrong by computing it from the final rating. The test that asserted the naive and correct answers *differ* is deleted, deliberately — it documented a trap that no longer exists and would otherwise assert behaviour the code does not have.
- **Closing a session changes no standing.** It is now pure bookkeeping about whether the evening is still running. `replay.test.ts` pins this, because it is the sort of thing a future change could quietly reintroduce.
- **Bands move mid-session.** Previously a band could only change at a boundary. The promise that nothing happens to you on an evening you did not play still holds, but it now holds because your rating did not move, rather than because band evaluation skipped you.
- **The end-of-session summary needed a different "before".** It computed the before-state by replaying with the session left *open*, which worked only while closing was the act that evaluated bands. That now yields an identical standing, so the screen would have reported that nobody ever changed band. It replays the log up to but excluding the session instead — the honest meaning of "before tonight". A regression test covers it; the previous smoke test asserted only the heading and would not have caught it.
- **Anti-flicker protection is now structural, and it is the only protection left.** A band is at least 150 wide and `DELTA_CAP` limits one set to 50, so no single set can move a player more than a third of a band. `stars.test.ts` asserts `width >= 2 * DELTA_CAP` and that a rating in the middle of a band cannot leave it on one set. **Those tests are load-bearing**: widening `DELTA_CAP` or narrowing a band would make stars flicker weekly, and nothing else would stop it.
- A player hovering near a threshold can now flicker between sessions, which #6 deliberately designed against. Accepted: flicker beside a visible number reads as true, where flicker beside a lone star read as broken.
