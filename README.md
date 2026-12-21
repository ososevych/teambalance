# teambalance

Balance recreational volleyball teams by player rating, record set results, and let the ratings
update so the next split is better than the last.

Built for one real group: a Sunday 11:00–13:00 court booking in Kraków, a pool of about twenty
people, two teams, roughly five sets an evening. It is in use, not a demo.

- **Players' dashboard** (public, no sign-in): https://ososevych.github.io/teambalance/dashboard.html
- **Organizer app** (needs a token): https://ososevych.github.io/teambalance/

## The problem

10–12 players turn up (up to 14 before January 2027) from a pool of twenty-odd. Two teams, often uneven sides (6v5, 7v6), two
hours of play. Splitting the teams is done by eye, usually at random, and a lopsided split
wastes the evening — the stronger side coasts, the weaker side stops trying, and nobody gets a
good game. Mid-session rebalancing happens when it becomes obvious one side is far stronger,
which is late.

## The idea

- **A single rating per player**, seeded by hand once and then moved by results.
- **Balanced lineup generation** from whoever actually turned up, by enumerating every possible
  split and scoring it, rather than approximating.
- **Set-level results with margin of victory** feeding the rating update: 25–23 and 25–10 are
  not the same evidence.
- **Mid-session rebalance** that re-splits the same players at their current ratings.
- **A player-facing dashboard** — rating curve, badges, streaks, session history — because the
  first evening showed that people play visibly harder when the sets are rated.

## Why rate individuals from team results at all?

This is the part worth justifying, because professional sports mostly *don't* do it.

Rating individuals from team outcomes runs into **collinearity**: if two players always appear
together, their results are identical and no algorithm can tell which of them is responsible.
A professional squad stays largely intact for a season, so that is the normal case there. The
serious approaches work around it with much heavier machinery:

- **Regularized Adjusted Plus-Minus (RAPM)** — ridge regression over every lineup combination,
  isolating one player's contribution from their team-mates' and opponents'. The standard
  approach in basketball and hockey analytics; public NBA models such as DARKO, EPM and the
  former FiveThirtyEight RAPTOR belong to this family.
- **TrueSkill** — Microsoft's Bayesian descendant of Elo, built for Xbox Live team matchmaking.
  Each player carries a skill estimate *and* an uncertainty, and a team result updates every
  member against the combined ratings on both sides.
- **Lineup-weighted player Elo** — experimental models where a team's pre-game rating is the
  weighted average of its active players' ratings, and points transfer between individuals
  afterwards. This is the family teambalance belongs to.

**The reason a simple per-player Elo is defensible here is the shuffling.** Online games can get
away with personal ratings because matchmaking throws you in with different people every match,
and that is exactly this group's situation: teams are redrawn every week and again mid-session.
Over a couple of months every player has been alongside and against nearly everyone else.

And the shuffling is not incidental. When several splits score as equally balanced, the balancer
deliberately prefers the one pairing players with team-mates they have *not* had recently. That
rule was added for variety — but it is also what keeps the ratings identifiable, because it is
what breaks the collinearity. **The reshuffling is not only fairer; it is what makes the ratings
mean anything.**

## What this deliberately does not do

Being honest about the limits is part of the design, not a disclaimer:

- **No uncertainty model.** TrueSkill would carry a variance per player. This keeps one number
  and a games-played counter that moves new players faster. Simpler, and weaker.
- **No roles.** A setter holding a side together and a hitter finishing points are
  indistinguishable to it. Position data does not exist in the pool.
- **The short-handed handicap is an estimate.** A side playing a player down is credited 60
  rating points of effective strength, derived from the organizer's judgement that a five beats
  an equal six about 40–45% of the time. No prior art was found to check it against; only real
  6v5 results can confirm it.
- **Margin of victory is a deliberate divergence** from the closest commercial reference
  (Playtomic, which rates padel from team results on an average-of-players basis but appears not
  to use margin at all). Defensible from volleyball analytics, but construction rather than
  citation.
- **Ratings are not zero-sum and are not re-centred**, so the pool mean drifts slowly and the
  absolute band thresholds will eventually need a manual nudge.

## How it is built

A static front-end with no backend. The data is a single JSON document in a separate GitHub
repository, written through the Contents API with the blob SHA as a write precondition, so a
stale write is rejected rather than silently clobbering. The organizer's write token is pasted
once and kept in `localStorage`, never in the bundle. The dashboard reads the same public
document with no credential at all.

**Every rating, band, badge and streak is derived by replaying the set log on load — none of it
is stored.** So correcting a mistyped score re-settles the entire history, and recalibrating a
constant re-rates the past. That property is the backbone of the design; see
[`docs/adr/0002-ratings-are-derived-not-stored.md`](docs/adr/0002-ratings-are-derived-not-stored.md).

Ratings were hidden from players in the first version and are now public — the reasoning, and
why it rests on *this* group rather than on the product, is in
[`docs/adr/0003-ratings-are-public.md`](docs/adr/0003-ratings-are-public.md).

- Vocabulary: [`GLOSSARY.md`](GLOSSARY.md). Note that "game" is not a word here — say *set* (the
  rated event) or *session* (the booked slot).
- Decisions: [`docs/adr/`](docs/adr/).
- Design history: the issues labelled `wayfinder:map`. The first map is closed, having put the
  app on court; the open one covers the players' dashboard.
