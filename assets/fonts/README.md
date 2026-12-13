# Fonts for the share card

Three static instances of **Inter** (Rasmus Andersson), SIL OFL 1.1 — see `OFL.txt`.

These are checked in deliberately rather than installed. `scripts/buildShare.ts` rasterises
the session share card with `@resvg/resvg-js`, and **nothing resolves fonts for it**: a build
machine has no browser and GitHub's runners have almost no fonts installed. A missing face
there does not fail — it silently falls back to whatever the renderer can find, and the card
ships looking wrong. Pinning the exact files is what makes the PNG identical on a laptop and
in CI.

Two things to know before changing them:

- **The family name must be `Inter`.** `src/share/sessionCard.ts` names it in `font-family`,
  and resvg matches on the font's internal name table, not the filename.
- **TTF or OTF only.** `woff` and `woff2` are *accepted and ignored* by resvg's font database,
  which is the same silent fallback as above. `@fontsource/inter` ships only woff/woff2, which
  is why it is not used here.

`scripts/buildShare.ts` checks the rendered card against a blank one and fails the build if
they match, so a font that stops loading breaks the deploy instead of shipping quietly.
