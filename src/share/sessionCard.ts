import type { SessionSummary } from "../core/sessionSummary.js";

/**
 * The link preview card for one session, as SVG.
 *
 * ## Why this exists at all
 *
 * Telegram (and every other chat client) fetches a shared URL and reads
 * `<head>` **without running any JavaScript**. The dashboard is one static
 * shell that renders every session client-side, so a `?session=…` link has
 * nothing session-specific in its head and previews as the site's front page.
 * The build emits a real page per session, and this is the picture on it.
 *
 * ## Why SVG, and why hand-authored
 *
 * The card is flat rectangles and text, so it needs no browser to draw — which
 * keeps it a **pure function of the summary**, testable without a DOM, and
 * keeps a 300MB headless Chromium out of the deploy. `scripts/buildShare.ts`
 * rasterises the result to the PNG that chat clients actually accept.
 *
 * ## Why the ribbon
 *
 * One row per player, one block per set, won in solid and lost in pale. A
 * pattern reads at thumbnail size where a paragraph does not, and it says
 * something true about the evening before a single number is read: an unbroken
 * row is somebody who won everything.
 *
 * ## Fonts
 *
 * `CARD_FONT` must be the family name **inside** the font file, because resvg
 * matches on the name table and not on the filename. Nothing resolves fonts for
 * a build machine, so `buildShare.ts` passes the bundled files explicitly; a
 * face it cannot load is not an error there, it is a silent fallback to
 * whatever the renderer can find. See `assets/fonts/README.md`.
 */

/** Chat clients crop around 1.91:1; 1200×630 is the size they all accept. */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

/** Rows that fit the card without the names turning into slivers. */
export const CARD_ROWS = 7;

/** The family name in `assets/fonts/Inter-*.ttf`, not a filename. */
export const CARD_FONT = "Inter";

/*
 * Fixed, explicit colours: this renders to a PNG once, so there is no viewer
 * theme to respond to. They match the dashboard's light palette so the card and
 * the page it links to look like the same product.
 */
const INK = "#16191d";
const INK_2 = "#566070";
const INK_3 = "#868fa0";
const SURFACE = "#fcfcfb";
const WIN = "#15704a";
const LOSS_PALE = "#e4c2c5";
const LINE = "#dbdfe6";

const esc = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c] as string,
  );

const signed = (value: number): string => (value > 0 ? `+${String(value)}` : String(value));

export interface SessionCardInput {
  /** The session's own label, e.g. "Sunday 13 Dec". */
  label: string;
  summary: SessionSummary;
  /** Sets in the session, which is the ribbon's width. */
  setCount: number;
  /** Everyone who turned up, for the footer count. */
  attendeeCount: number;
}

/**
 * The headline sentence.
 *
 * Written from the shape of the evening rather than from a template, because
 * "two unbroken rows" is a reason to tap and "Session results" is not.
 */
export function cardTitle(input: SessionCardInput): string {
  const { best, tiedWithBest } = input.summary;
  if (!best) return `${input.label} — no sets yet`;

  const swept = best.setsWon === best.setsPlayed && best.setsPlayed > 1;
  if (swept && tiedWithBest.length > 0) {
    const rows = tiedWithBest.length + 1;
    return `${input.label} — ${String(rows)} unbroken rows`;
  }
  if (swept) return `${input.label} — ${best.name} won all ${String(best.setsPlayed)}`;
  // Deliberately without the score: "5 of 6" pushed the headline past the card
  // at a readable size, and the figure is on the ribbon directly underneath.
  return `${input.label} — ${best.name} took it`;
}

/**
 * Headline size that fits the card.
 *
 * The rasteriser lays text out but will not reflow or shrink it, so an
 * overlong title runs off the edge — and the names here are real people's,
 * which is not a length this code gets to choose. Inter Bold averages close to
 * 0.52em per character; solving that for the available width gives a size that
 * fits, floored so a very long title shrinks to truncation rather than to
 * nothing.
 */
export function titleFontSize(title: string, available: number): number {
  const ideal = available / (0.52 * Math.max(1, title.length));
  return Math.max(34, Math.min(54, Math.floor(ideal)));
}

/** The sentence under the title, where a client shows one. */
export function cardDescription(input: SessionCardInput): string {
  const { best, tiedWithBest, bandUp, bandDown } = input.summary;
  if (!best) return `${String(input.attendeeCount)} players, no sets recorded yet.`;

  const parts: string[] = [];
  const names =
    tiedWithBest.length > 0
      ? `${best.name} and ${tiedWithBest.map((line) => line.name).join(", ")}`
      : best.name;
  parts.push(
    tiedWithBest.length > 0
      ? `${names} each won ${String(best.setsWon)} of ${String(best.setsPlayed)}.`
      : `${names} ${signed(best.delta)}${
          best.starsAfter > best.starsBefore ? ` and a ${ordinal(best.starsAfter)} star` : ""
        }.`,
  );
  parts.push(
    `${String(input.setCount)} ${input.setCount === 1 ? "set" : "sets"}, ${String(
      input.attendeeCount,
    )} players.`,
  );
  const bands = bandUp.length + bandDown.length;
  if (bands > 0) parts.push(`${String(bands)} ${bands === 1 ? "band" : "bands"} changed.`);
  return parts.join(" ");
}

const ORDINALS = ["", "first", "second", "third", "fourth", "fifth"] as const;
const ordinal = (n: number): string => ORDINALS[n] ?? String(n);

/**
 * Draw the card.
 *
 * Laid out in absolute coordinates because the output is one fixed size — there
 * is no responsive case to serve, and arithmetic is easier to check than a
 * layout engine that is not present at render time.
 */
export function renderSessionCard(input: SessionCardInput): string {
  const { summary } = input;
  const pad = 52;
  const sets = Math.max(1, input.setCount);
  // Truncation is the backstop below the smallest size the headline shrinks to.
  const title = truncate(cardTitle(input), 62);

  // The best player first, then whoever matched them, then the rest by move —
  // so the unbroken rows are at the top where the crop is safest.
  const ordered = [
    ...(summary.best ? [summary.best] : []),
    ...summary.tiedWithBest,
    ...summary.lines.filter(
      (line) =>
        line.id !== summary.best?.id && !summary.tiedWithBest.some((tie) => tie.id === line.id),
    ),
  ].slice(0, CARD_ROWS);

  const nameCol = 210;
  const ribbonLeft = pad + nameCol;
  const ribbonWidth = CARD_WIDTH - ribbonLeft - pad;
  const gap = 8;
  const cellWidth = (ribbonWidth - gap * (sets - 1)) / sets;
  const rowHeight = 30;
  const rowGap = 8;
  const ribbonTop = 232;

  const rows = ordered
    .map((line, index) => {
      const y = ribbonTop + index * (rowHeight + rowGap);
      const cells = Array.from({ length: sets }, (_, setIndex) => {
        const won = line.resultBySet[setIndex];
        // A player who sat a set out gets neither colour: the gap is the point.
        if (won === null || won === undefined) return "";
        const x = ribbonLeft + setIndex * (cellWidth + gap);
        return `<rect x="${x.toFixed(1)}" y="${String(y)}" width="${cellWidth.toFixed(1)}"
          height="${String(rowHeight)}" rx="5" fill="${won ? WIN : LOSS_PALE}" />`;
      }).join("");

      return `<text x="${String(pad)}" y="${String(y + rowHeight / 2 + 7)}" fill="${INK_2}"
          font-family="${CARD_FONT}" font-size="21" font-weight="600">${esc(
            truncate(line.name, 18),
          )}</text>
        ${cells}`;
    })
    .join("");

  const hidden = summary.lines.length - ordered.length;
  const footLeft = summary.best
    ? `${esc(summary.best.name)} ${signed(summary.best.delta)}${
        summary.best.starsAfter > summary.best.starsBefore
          ? ` · a ${ordinal(summary.best.starsAfter)} star`
          : ""
      }`
    : "No sets recorded";
  // "more below" would be a lie on a fixed-size picture — there is no below.
  const footRight = `${String(input.attendeeCount)} players${
    hidden > 0 ? ` · ${String(hidden)} more on the page` : ""
  }`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(CARD_WIDTH)}"
      height="${String(CARD_HEIGHT)}" viewBox="0 0 ${String(CARD_WIDTH)} ${String(CARD_HEIGHT)}">
    <rect width="${String(CARD_WIDTH)}" height="${String(CARD_HEIGHT)}" fill="${SURFACE}" />

    <text x="${String(pad)}" y="${String(pad + 26)}" fill="${INK_3}" font-family="${CARD_FONT}"
      font-size="22" font-weight="700" letter-spacing="2.6">SUNDAY VOLLEYBALL · KRAKÓW</text>

    <text x="${String(pad)}" y="${String(pad + 104)}" fill="${INK}" font-family="${CARD_FONT}"
      font-size="${String(titleFontSize(title, CARD_WIDTH - pad * 2))}" font-weight="700"
      letter-spacing="-1.4">${esc(title)}</text>

    <text x="${String(pad)}" y="${String(pad + 152)}" fill="${INK_2}" font-family="${CARD_FONT}"
      font-size="25" font-weight="500">${esc(truncate(ribbonCaption(input), 68))}</text>

    ${rows}

    <line x1="${String(pad)}" y1="${String(CARD_HEIGHT - pad - 44)}"
      x2="${String(CARD_WIDTH - pad)}" y2="${String(CARD_HEIGHT - pad - 44)}"
      stroke="${LINE}" stroke-width="1" />

    <text x="${String(pad)}" y="${String(CARD_HEIGHT - pad)}" fill="${INK}"
      font-family="${CARD_FONT}" font-size="24" font-weight="650">${footLeft}</text>
    <text x="${String(CARD_WIDTH - pad)}" y="${String(CARD_HEIGHT - pad)}" fill="${INK_3}"
      font-family="${CARD_FONT}" font-size="24" font-weight="500"
      text-anchor="end">${esc(footRight)}</text>
  </svg>`;
}

/** The one line that tells a stranger what the blocks mean. */
function ribbonCaption(input: SessionCardInput): string {
  if (!input.summary.best) return `${String(input.attendeeCount)} players`;
  return `${String(input.setCount)} ${
    input.setCount === 1 ? "set" : "sets"
  } · each row a player, each block a set — solid won, pale lost`;
}

/** Keep a long name from running under the ribbon. */
function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}
