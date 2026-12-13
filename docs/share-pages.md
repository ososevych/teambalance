# Share pages

A session's link pasted into Telegram should preview as that session: a title, a sentence, and
the ribbon card. This is how that works, and the one piece of it that lives outside this repo.

## Why the dashboard alone cannot do it

Telegram — and WhatsApp, Signal, Slack, iMessage — fetch a shared URL and read `<head>`.
**None of them run JavaScript.** `dashboard.html` is a single shell that renders every view
client-side from `db.json`, so every `?session=…` link returns the same `<title>` and no
`og:image`. Before this, sharing a session previewed as "The pool — Sunday volleyball" with no
picture, whichever session it was.

So the build emits a real page per session.

## What the build writes

`scripts/buildShare.ts` runs after `vite build` (both are in `pnpm build`). For each session it
writes into `dist/s/`:

| File | What it is |
| --- | --- |
| `<slug>.html` | `dashboard.html` with `og:` tags baked in and `<meta name="session-id">` naming the session |
| `<slug>.png` | the share card, 1200×630 |
| `index.json` | every session's id, slug and title |

The slug is the session's date (`2026-12-13`), from `src/share/slug.ts` — shared with the app so
the Share button and the build cannot disagree about where a page lives.

Nothing is stored (ADR 0002). The pages are re-derived from the set log on every build, so a
corrected score re-renders its own card and its own headline.

### The snapshot is only the preview

The `og:` tags are the log as it stood **at build time**. The page body still boots the live app,
so a reader always sees current figures — only a preview a chat client already scraped can lag,
and it catches up on the next build.

## The part that is not in this repo

The site rebuilds on a push to `main`. The data repo changes every Sunday without touching this
one, so closing a session has to ask this repo to rebuild. `deploy.yml` listens for a
`repository_dispatch` of type `data-changed`.

**To wire it up — this needs a person, once:**

1. Create a fine-grained PAT on the account that owns both repos.
   - Repository access: **only** `ososevych/teambalance`.
   - Permissions: **Contents → Read and write** (this is what `dispatches` requires).
   - Give it an expiry you will notice, and put a reminder where you will see it — a dead token
     fails silently, and the symptom is a stale preview, not an error.
2. In the **data** repo (`krakow-volleyball/teambalance-data`), add it as a secret named
   `SITE_DISPATCH_TOKEN`.
3. In the **data** repo, add `.github/workflows/notify-site.yml`:

```yaml
name: Notify site

# The organizer's app commits db.json whenever a set is recorded or a session
# closed. The site bakes a share card per session, so it has to rebuild.
on:
  push:
    branches: [main]
    paths: ['db.json']

jobs:
  notify:
    runs-on: ubuntu-latest
    steps:
      - name: Ask the site to rebuild
        env:
          TOKEN: ${{ secrets.SITE_DISPATCH_TOKEN }}
        run: |
          curl --fail --silent --show-error \
            -X POST \
            -H "Accept: application/vnd.github+json" \
            -H "Authorization: Bearer $TOKEN" \
            https://api.github.com/repos/ososevych/teambalance/dispatches \
            -d '{"event_type":"data-changed"}'
```

Until that exists, the share pages still build — they are just as old as the last push here. You
can always force one with **Actions → Deploy → Run workflow**.

### One thing to know about the rate

This fires on every push to `db.json`, and the organizer's app writes on every recorded set — so
an evening of six sets is six rebuilds. GitHub Pages soft-limits builds to 10 per hour (ADR
0001), which a long session could brush against. If that starts biting, the fix is to narrow the
trigger to session *closes* rather than every write; the app would need to say which is which.

## Checking it

Locally, against a file instead of the network:

```sh
DB_PATH=path/to/db.json pnpm build
open dist/s/2026-12-13.png
```

After a deploy, paste the link into a Telegram **Saved Messages** chat — it previews there
without bothering anybody. If Telegram has already cached an older version of a URL, forward it
to [@WebpageBot](https://t.me/WebpageBot) to clear it.

### If the preview is a plain grey card

- **No picture, title correct** — the `og:image` URL is wrong or not deployed yet. Open the PNG
  URL directly in a browser.
- **The site's front page instead of the session** — you shared `dashboard.html?session=…`
  rather than `s/<date>.html`. Use the Share button on the session page.
- **Nothing at all** — these pages carry `noindex, nofollow` deliberately (ADR 0003: unlisted,
  not private). Telegram generates previews for `noindex` pages, but if a client ever refuses,
  that meta tag is the first thing to test by removing — weigh it against the reason it is
  there before you do.

## Fonts

`assets/fonts/` is checked in on purpose, and `buildShare.ts` fails the build if the card renders
identically with and without them. See `assets/fonts/README.md` — a missing font here does not
throw, it silently substitutes, and the card ships looking wrong.
