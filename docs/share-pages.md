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

**This is wired up** (13 Dec 2026). It took three steps, recorded here because the token expires
and the workflow lives in a repo this one cannot see:

1. A fine-grained PAT on the account owning both repos — repository access **only**
   `ososevych/teambalance`, permission **Contents → Read and write**, which is what `dispatches`
   requires.
2. Stored in the **data** repo as the secret `SITE_DISPATCH_TOKEN`.
3. `.github/workflows/notify-site.yml` in the **data** repo, which POSTs a `data-changed`
   dispatch at this repo. It has `workflow_dispatch` too, so a stale preview can be fixed from
   there without waiting for a write.

Verified end to end: a manual run of that workflow produced a `repository_dispatch` build here
that deployed. You can always force one from either side — **Actions → Notify site** in the data
repo, or **Actions → Deploy → Run workflow** here.

### When the token expires

It fails **loudly**, which cost two extra lines in the workflow and is worth it. The step checks
the secret is non-empty and `curl` runs with `--fail`, so a dead or under-scoped PAT turns into a
red run in the data repo's Actions tab. Without that it is completely silent, and the symptom is
a link preview showing the wrong week — weeks later, with nothing that looks like an error.

### About the rate

The organizer's app commits on **every recorded set**, so a six-set evening would be six
rebuilds, against the Pages soft limit of ten an hour (ADR 0001). The workflow therefore carries:

```yaml
concurrency:
  group: notify-site
  cancel-in-progress: true
```

Only the newest run matters, because the site rebuilds from the whole file — so an evening
collapses to roughly one dispatch rather than one per set. If it still brushes the limit, the
next move is to narrow the trigger to session *closes*; the app would need to say which writes
are which.

### Changing that workflow

It is in the data repo, so `gh` cannot write it with the usual scopes — creating or updating
anything under `.github/workflows/` needs the `workflow` OAuth scope, and the API answers `404`
rather than `403` when it is missing. Clone over SSH and push; SSH is not subject to OAuth
scopes. Or run `gh auth refresh -s workflow` first.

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
