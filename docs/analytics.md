# Counting visits

The dashboard counts page views so there is some answer to "is anyone actually using this, and
what do they open". This is what it records, what it deliberately does not, and the one step
left to finish it.

## Where to look

**<https://krakow-volleyball.goatcounter.com>** — counting since 13 Dec 2026.

Two things that catch people out:

- **Your own laptop does not register.** GoatCounter ignores localhost, so `pnpm dev` and a
  local `pnpm preview` count nothing. Open the deployed URL to see a view land.
- **If the dashboard stays empty, check the site domain first.** GoatCounter drops page views
  whose domain does not match **Settings → Site domain**, and it does so silently — a working
  script and an empty dashboard with no error anywhere. It must be `ososevych.github.io`.

### Keep `no_onload` when touching the script tag

GoatCounter's own snippet does not have it, so pasting the stock version over the tag in
`dashboard.html` looks like a harmless tidy-up and quietly breaks the thing. This page renders
five views from one document; the automatic count sees only the first, and the result is a
report saying everyone looks at the pool and nobody ever opens a profile. There is a test
pinning the setting for that reason.

The site code is **public** — it is in the page source, which is fine and by design. The share
pages under `dist/s/` are rewritten from the built `dashboard.html`, so they pick up any change
to the tag on the next build.

## What gets recorded

| Page | Path |
| --- | --- |
| The pool | `/pool` |
| Sessions | `/sessions` |
| How it works | `/about` |
| A profile | `/player/cheba` |
| A session | `/session/2026-12-13` |
| Standings failed to load | `/error` |

Three things about that list are decisions rather than defaults, and they live in
`src/analytics/page.ts`:

- **Whose profile was opened is recorded.** It is the question the counter exists to answer.
  It is a count of openings and never of who did the opening — there is no cookie and no
  visitor identity — but it does mean a view ranking of nineteen named people exists on
  someone else's server. If a player objects, that is a reasonable thing to object to, and the
  fix is to drop the id from `pageViewOf`.
- **A session is named by its share slug**, so `/session/2026-12-13` is the same string as the
  link that was pasted into the group chat.
- **The query string never survives.** The router's `?player=…` and `?session=…` are replaced
  by the paths above, so one page cannot appear under several spellings — and a query parameter
  added later has to be let in deliberately rather than leaking by default.

Views are counted **from what was rendered, not from what the URL asked for**. A stale link to a
departed player falls through to the pool, and is counted as the pool.

## What it cannot tell you

- **Not "how often does the same person come back".** GoatCounter keeps no visitor identity;
  uniqueness is a hash rotated daily and discarded. You get distinct visitors per day, not
  returning individuals over time. This is the trade that buys no cookie banner.
- **Not who looked at what.** There is nothing in the data that joins a person to a page.
- **Not anyone who opted out** (below), is behind an ad blocker, or has JavaScript off.

Treat the numbers as a shape, not a census.

## Opting out

The page honours **Do Not Track** and **Global Privacy Control**. Both are browser settings a
player already has, and `track()` returns before queuing anything, so an opted-out view is never
even held in memory.

There is deliberately **no in-page opt-out switch**, and the reason is structural: a switch has
to remember a choice, and every module in this bundle is held to a test that it
*never touches `localStorage`* (`src/ui/dashboard.test.ts`). That rule is the credential
boundary from #10 and #33 — the public dashboard must contain no code that reads browser
storage, so it cannot reach the organizer's token even by accident. A visit counter is exactly
the sort of thing that would erode it one key at a time. Adding a switch is possible, but it
means deciding to narrow that test, which is a decision worth making on purpose.

## Telling the players

ADR 0003 says the players are told what this page is "in those terms" rather than left to assume
a privacy it does not have. The **How it works** page therefore says, in plain words, that the
page is unlisted rather than private, that visits are counted including whose profile is opened,
that nobody can see what any individual looked at, and how to turn it off. There are tests
pinning each of those sentences, so the disclosure cannot quietly fall off the page while the
counting stays.

If the recording ever widens, that text widens first.

## Why GoatCounter

No cookie, so no consent banner — which matters: the players are in the EU, and a cookie-based
counter would need an interstitial on a page meant to be opened between sets in a sports hall.
EU-run, no IP stored, about 3KB, free at this scale. The alternatives considered were Umami
Cloud (nicer dashboard, a vendor account) and Plausible (better still, ~€9/month, hard to
justify for a Sunday volleyball group). Google Analytics was ruled out: cookies, a consent
banner, and the players' browsing handed to an ad company.

## Changing it

`src/analytics/page.ts` decides **what is recorded about people** and is pure, so it is readable
in one screen and pinned by tests. `src/analytics/track.ts` only puts it on the wire. Keep that
split — the privacy-relevant decision should never be buried in transport code.
