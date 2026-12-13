# teambalance

Recreational volleyball team balancing with a hidden Elo-style player rating. See `README.md`
for the problem and the idea.

## Agent skills

- `docs/agents/issue-tracker.md` — issues live in GitHub Issues, driven with the `gh` CLI;
  includes the wayfinding operations (`wayfinder:map`, child tickets, native blocking).
- `docs/agents/domain.md` — single-context repo: `GLOSSARY.md` at the root, ADRs in `docs/adr/`.
- `docs/share-pages.md` — why `pnpm build` emits a page per session into `dist/s/`, and the
  one piece of the chain that lives in the **data** repo.

## Working agreements

- The design is charted as wayfinder maps: issues labelled `wayfinder:map`. Read the open one
  before proposing design changes. There are two — #1 is **closed**, the v1 effort that put the
  app on court on Sun 29 Nov 2026, kept for its decision record; #26 is the **live** map, the
  players' own view.
- **Exact player ratings are public** — shown to players on a public dashboard, as a ranked pool
  table and a per-player chart with the star bands as coloured zones. This **reverses** the v1
  invariant that players saw a coarse star band only; see `docs/adr/0003-ratings-are-public.md`
  for why, and note that the reasoning rests on *this group*, not on the product.
- Ratings, star bands, badges and streaks are all **derived by replaying the set log** and never
  stored (`docs/adr/0002-ratings-are-derived-not-stored.md`). Anything new in that family should
  be a pure function of the log too.
- **A shared link previews from a baked page, not from the app.** Chat clients read `<head>`
  and never run JavaScript, so `dashboard.html?session=…` cannot preview as a session.
  `pnpm build` writes `dist/s/<date>.html` + `.png` per session, and the app's Share button
  points there. The slug rule is in `src/share/slug.ts` and is shared by both — do not
  reimplement it. `docs/share-pages.md` has the rest.
- **"Game" is not a word in this domain.** `GLOSSARY.md` lists it under _Avoid_ for both **Set**
  and **Session**, because it blurs the two units replay depends on. Say *set* (the rated event)
  or *session* (the booked slot), and correct the word when it appears — including when the
  organizer uses it, at their own request.
