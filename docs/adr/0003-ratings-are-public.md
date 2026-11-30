# Exact ratings are public

Players see their exact rating. The dashboard is a public, unlisted page showing a ranked table of the whole pool and a per-player chart of the exact rating over time, with the star bands drawn as coloured zones behind the curve.

This reverses the v1 product invariant. Through `#5`–`#24` the exact rating was deliberately hidden: players saw a coarse 1–5 star band only, `CLAUDE.md` named it a product invariant rather than a display preference, and a test asserted that no screen renders a seed value. That decision was sound for the reasoning available at the time — a visible ladder among friends has a visible bottom, and the person at the bottom sees it every week.

Night one changed the evidence. Players knew the sets were rated and played visibly harder for the win, and the asks that came back were all for *more* disclosure: a rating chart, a game log, achievement badges. The organizer judged that this particular group — a technically literate crowd who read Codeforces ratings fluently — treats a rating as motivation rather than as a verdict, and overruled the invariant knowingly.

**The premise is the group, not the product.** This decision would not transfer to a different crowd, and it is the first thing to revisit if the dashboard lands badly.

## Consequences

- **`teambalance-data` becomes public, and that is the whole read path.** No publish step, no derived player-safe document, no third repo. Because `replay()` is a pure function living in a public repo, publishing the log publishes the exact ratings by construction — anyone holding `db.json` can compute every rating, since the formula is already published. So once disclosure is accepted, a derived-document boundary buys nothing and costs a moving part. The dashboard fetches `db.json` and runs the replay that already exists.
- **Hiding is no longer available as a cheap reversal.** A public repo exposes its entire git history permanently. Reverting this decision would mean the ratings stay public for everything already pushed; only future data could be withdrawn.
- **The band stabilizers become questionable.** A 25-point hysteresis and a one-session demotion lag exist to keep a *coarse, solitary* signal stable. Against a visible number they produce visible contradictions — a point inside the 4-star zone beside a 3-star badge. Whether to retire them is deliberately a separate decision, because retiring them also deletes the most intricate part of `replay()` and the warning in ADR 0002 that guards it.
- **The disclosure boundary is no longer enforced by code.** It used to be: the data repo was private and a test forbade rendering a seed value. Now the only boundary is which fields the dashboard chooses to render, and the data behind it is fully public. Any future field added to `db.json` is published the moment it is written.
- **Photos are now a live hazard rather than a deferred feature.** `avatars.json` is empty and nothing writes it. With the data repo public, adding photos would publish ~19 identifiable faces — which `#9` explicitly refused to do — so an avatar upload flow must not be built as a convenience without revisiting that refusal.
- Names stay as they are: first name plus a last initial for most of the pool. The dashboard carries `noindex` and no inbound links, which makes it **unlisted, not private**, and the players should be told it in those terms.
