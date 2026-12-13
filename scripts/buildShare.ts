import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_REPO } from "../src/config.js";
import { deriveSessionSummaries } from "../src/core/sessionSummary.js";
import type { Db } from "../src/core/types.js";
import {
  CARD_FONT,
  CARD_HEIGHT,
  CARD_WIDTH,
  cardDescription,
  cardTitle,
  renderSessionCard,
  type SessionCardInput,
} from "../src/share/sessionCard.js";
import { slugsFor } from "../src/share/slug.js";

/**
 * Emit a real page per session, so a shared link previews as that session.
 *
 * Telegram — and every other chat client — fetches a URL and reads `<head>`
 * **without running JavaScript**. `dashboard.html` is one shell that renders
 * every session client-side, so `?session=…` has nothing session-specific in
 * its head: every link previews as the site's front page with no picture. This
 * runs after `vite build` and writes, per session:
 *
 *   dist/s/<slug>.html   the dashboard shell, with og: tags and the session
 *                        pinned in a meta tag
 *   dist/s/<slug>.png    the share card
 *
 * Nothing is stored anywhere (ADR 0002): the pages are re-derived from the set
 * log every build, so a corrected score re-renders its own card.
 *
 * ## The snapshot is only the preview
 *
 * The baked `og:` tags are a snapshot of the log at build time. The page body
 * still boots the live app, so what a *reader* sees is always current — only
 * the preview a chat client already scraped can lag, and a rebuild fixes it.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "dist");
const shareDir = join(dist, "s");

/** The site's own origin, for absolute og: URLs — relative ones are ignored. */
const SITE = process.env.SITE_ORIGIN ?? "https://ososevych.github.io";
const BASE = process.env.BASE ?? "/teambalance/";

const FONT_FILES = ["400Regular", "600SemiBold", "700Bold"].map((weight) =>
  join(root, "assets", "fonts", `Inter-${weight}.ttf`),
);

const RAW_URL = `https://raw.githubusercontent.com/${DATA_REPO.owner}/${DATA_REPO.repo}/${DATA_REPO.branch}/${DATA_REPO.path}`;

const esc = (value: string): string =>
  value.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string,
  );

async function loadDb(): Promise<Db> {
  const local = process.env.DB_PATH;
  if (local !== undefined) {
    console.log(`share: reading ${local}`);
    return JSON.parse(readFileSync(local, "utf8")) as Db;
  }
  console.log(`share: fetching ${RAW_URL}`);
  // Retried, because this now sits between a code change and a deploy: a blip
  // reaching GitHub should not stop an unrelated release. Three failures is a
  // real outage and should stop it, rather than shipping a site whose share
  // pages quietly do not exist.
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(RAW_URL);
      if (response.ok) return (await response.json()) as Db;
      lastError = `GitHub returned ${String(response.status)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "the request failed";
    }
    console.warn(`share: attempt ${String(attempt)} failed (${lastError})`);
    if (attempt < 3) await new Promise((done) => setTimeout(done, attempt * 2000));
  }
  throw new Error(`could not read the set log after 3 attempts: ${lastError}`);
}

/**
 * Rasterise, and refuse to ship a card whose text did not draw.
 *
 * resvg does not fail on a font it cannot load — it quietly substitutes, and
 * on a bare CI runner that means a card with the wrong face or no text at all.
 * Comparing against the same card rendered with no fonts turns that silence
 * into a failed build.
 */
function toPng(svg: string): Buffer {
  const withFonts = new Resvg(svg, {
    font: { fontFiles: FONT_FILES, defaultFontFamily: CARD_FONT, loadSystemFonts: false },
  })
    .render()
    .asPng();

  const withoutFonts = new Resvg(svg, {
    font: { fontFiles: [], defaultFontFamily: CARD_FONT, loadSystemFonts: false },
  })
    .render()
    .asPng();

  if (withFonts.equals(withoutFonts)) {
    throw new Error(
      `the share card rendered identically with and without ${CARD_FONT} — the bundled font did not load. See assets/fonts/README.md.`,
    );
  }
  return withFonts;
}

/**
 * The per-session page: the built dashboard shell, plus a head that says which
 * session this is.
 *
 * Built by rewriting `dist/dashboard.html` rather than by templating a copy, so
 * the hashed script and stylesheet names Vite just emitted are picked up
 * automatically and this never has to know what they are. Their paths need no
 * adjusting for the extra directory: Vite writes them absolute from `base`.
 */
function pageFor(shell: string, session: { id: string; slug: string }, card: {
  title: string;
  description: string;
}): string {
  const url = `${SITE}${BASE}s/${session.slug}.html`;
  const head = [
    `<meta name="session-id" content="${esc(session.id)}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="Sunday volleyball" />`,
    `<meta property="og:title" content="${esc(card.title)}" />`,
    `<meta property="og:description" content="${esc(card.description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(`${SITE}${BASE}s/${session.slug}.png`)}" />`,
    `<meta property="og:image:width" content="${String(CARD_WIDTH)}" />`,
    `<meta property="og:image:height" content="${String(CARD_HEIGHT)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<title>${esc(card.title)}</title>`,
  ].join("\n    ");

  return (
    shell
      // The shell's own title would otherwise win: a document's first <title>
      // is the one a scraper takes.
      .replace(/<title>[\s\S]*?<\/title>/, "")
      .replace("</head>", `  ${head}\n  </head>`)
  );
}

async function main(): Promise<void> {
  const db = await loadDb();
  const summaries = deriveSessionSummaries(db);
  const shell = readFileSync(join(dist, "dashboard.html"), "utf8");

  mkdirSync(shareDir, { recursive: true });
  // The same rule the app's share button uses, so a link it hands out is a
  // page this actually wrote.
  const slugs = slugsFor(db.sessions);
  const index: Array<{ id: string; slug: string; title: string }> = [];

  for (const session of db.sessions) {
    const summary = summaries.get(session.id);
    const slug = slugs.get(session.id);
    if (!summary || slug === undefined) continue;

    const input: SessionCardInput = {
      label: session.label,
      summary,
      setCount: session.sets.length,
      attendeeCount: session.attendees.length,
    };
    const title = cardTitle(input);
    const description = cardDescription(input);

    writeFileSync(join(shareDir, `${slug}.png`), toPng(renderSessionCard(input)));
    writeFileSync(
      join(shareDir, `${slug}.html`),
      pageFor(shell, { id: session.id, slug }, { title, description }),
      "utf8",
    );
    index.push({ id: session.id, slug, title });
    console.log(`share: ${slug}  ${title}`);
  }

  // So the app can turn a session id into its shareable URL without repeating
  // the slug rule in the browser.
  writeFileSync(join(shareDir, "index.json"), JSON.stringify(index, null, 2), "utf8");
  console.log(`share: wrote ${String(index.length)} session pages to dist/s/`);
}

await main();
