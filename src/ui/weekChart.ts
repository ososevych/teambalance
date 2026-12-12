import type { PlayedWeek } from "../core/weeks.js";

/**
 * The season by week: one column per week, one block per set.
 *
 * Like the rating curve, drawn at a measured pixel width rather than a scaled
 * viewBox, so the month labels stay legible on a phone.
 *
 * ## Why a win is a fill and not a colour
 *
 * A won set is solid, a lost set is hatched. The obvious alternative — green
 * for won, red for lost — fails for red–green colourblind viewers: the
 * dashboard's own `--win` and `--loss` sit at ΔE 1.3 in OKLab under deuteranopia
 * in dark mode, which is to say indistinguishable. Encoding the outcome as a
 * *fill pattern* carries it in form rather than hue, so it survives colour
 * blindness, greyscale printing and forced-colours mode alike.
 *
 * ## Weeks away
 *
 * A week with no sets gets a low tick on the baseline rather than nothing at
 * all. An empty column and a column that is simply off the end of the data
 * would otherwise look identical, and "was away" is information.
 */

export interface WeekChartOptions {
  width: number;
  /** Tallest a column may get. Columns scale to the busiest week. */
  height: number;
}

export interface RenderedWeekChart {
  svg: string;
  /** Pixel centre of a column, for placing the tooltip. */
  at: (index: number) => { x: number; y: number };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const PAD = { top: 6, bottom: 20 };
/** Narrowest a week may be drawn before the chart scrolls instead of squeezing. */
const MIN_COL = 9;
const MAX_COL = 22;
const GAP = 2.5;
/** Tallest one set may be drawn. See the comment on `unit` for why it is
 *  capped rather than scaled to each player's busiest week. */
export const BLOCK_MAX = 14;

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const monthOf = (weekStart: string): number => new Date(`${weekStart}T00:00:00Z`).getUTCMonth();

export function renderWeekChart(run: PlayedWeek[], options: WeekChartOptions): RenderedWeekChart {
  const { height: H } = options;
  const plotH = H - PAD.top - PAD.bottom;

  if (run.length === 0) {
    return {
      svg: `<svg class="week-chart" width="${String(options.width)}" height="${String(H)}" viewBox="0 0 ${String(options.width)} ${String(H)}" role="img" aria-label="No weeks to show yet">
        <text class="week-empty" x="${String(options.width / 2)}" y="${String(H / 2)}" text-anchor="middle">The first week starts at the first set played.</text>
      </svg>`,
      at: () => ({ x: 0, y: 0 }),
    };
  }

  // Columns take the room they can get, within bounds. Below MIN_COL the chart
  // is wider than its host and scrolls, which beats shaving columns to nothing.
  const col = Math.max(MIN_COL, Math.min(MAX_COL, options.width / run.length));
  const W = Math.max(options.width, col * run.length);

  // A block is one set, up to BLOCK_MAX tall, and only shrinks when a busy
  // week would otherwise overflow.
  //
  // The cap is what makes two profiles comparable. Without it every chart
  // would scale to its own busiest week, so a player whose best week was two
  // sets would draw the same full-height column as one who played eight — and
  // the chart's most obvious reading, "how much does this person play", would
  // be the one thing it got wrong. Capped, a column's height is an absolute
  // quantity and a short chart is honestly short.
  const busiest = Math.max(1, ...run.map((w) => w.sets));
  const unit = Math.min(BLOCK_MAX, plotH / busiest);
  const baseline = PAD.top + plotH;

  const one = (v: number): string => v.toFixed(1);

  let columns = "";
  let labels = "";
  run.forEach((week, i) => {
    const x = i * col;
    const blockW = Math.max(3, col - GAP);

    if (week.sets === 0) {
      columns += `<rect class="week-away" x="${one(x + GAP / 2)}" y="${one(baseline - 2)}" width="${one(blockW)}" height="2" rx="1"/>`;
    }
    for (let s = 0; s < week.sets; s += 1) {
      // Won sets stack from the baseline up, so the solid part of a column is
      // always its foot — a column's height is turnout, its solidity is form.
      const won = s < week.won;
      const y = baseline - (s + 1) * unit;
      columns += `<rect class="week-set ${won ? "won" : "lost"}" x="${one(x + GAP / 2)}" y="${one(y + GAP / 2)}" width="${one(blockW)}" height="${one(Math.max(1, unit - GAP))}" rx="1.5"/>`;
    }

    const newMonth = i === 0 || monthOf((run[i - 1] as PlayedWeek).weekStart) !== monthOf(week.weekStart);
    // Only label a month if there is room for the word; otherwise the ticks
    // pile into illegible mush.
    if (newMonth && col >= 11) {
      labels += `<text class="axis" x="${one(x + GAP / 2)}" y="${String(H - 6)}">${MONTHS[monthOf(week.weekStart)] as string}</text>`;
    }

    /*
     * A played week opens its session; a week away opens nothing.
     *
     * `data-session` is the same hook the ladder rows and session cards use, so
     * the page's existing opener wires the click and the keyboard for free
     * rather than this chart growing its own navigation.
     *
     * Where two sessions fell in one week the cell merged them, and it links
     * the first: the alternative is a cell that silently drops one, and a
     * Saturday practice run alongside the Sunday slot has never happened yet.
     */
    const target = week.sessionIds[0];
    const openable = week.sets > 0 && target !== undefined;
    columns += `<rect class="week-hit${openable ? " openable" : ""}" data-week="${String(i)}"${
      openable ? ` data-session="${esc(target)}"` : ""
    } fill="transparent" x="${one(x)}" y="${String(PAD.top)}" width="${one(col)}" height="${one(plotH)}" tabindex="0" role="${
      openable ? "button" : "img"
    }" aria-label="${esc(openable ? `Open ${weekLabel(week)}` : weekLabel(week))}"><title>${esc(weekLabel(week))}</title></rect>`;
  });

  return {
    svg: `<svg class="week-chart" width="${String(Math.round(W))}" height="${String(H)}" viewBox="0 0 ${String(Math.round(W))} ${String(H)}"
       role="img" aria-label="Sets played each week, solid for won and hatched for lost">
      <defs>
        <pattern id="week-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" stroke-width="2"/>
        </pattern>
      </defs>
      <line class="week-baseline" x1="0" x2="${one(W)}" y1="${one(baseline)}" y2="${one(baseline)}"/>
      ${columns}${labels}
    </svg>`,
    at: (index) => ({ x: index * col + col / 2, y: baseline - (run[index]?.sets ?? 0) * unit }),
  };
}

/** One week in words. Used for the tooltip, the title and the aria-label. */
export function weekLabel(week: PlayedWeek): string {
  const date = new Date(`${week.weekStart}T00:00:00Z`);
  const when = `week of ${String(date.getUTCDate())} ${MONTHS[date.getUTCMonth()] as string}`;
  if (week.sets === 0) return `Away, ${when}`;
  const name = week.labels.length > 0 ? week.labels.join(" · ") : when;
  const sets = `${String(week.sets)} ${week.sets === 1 ? "set" : "sets"}`;
  return `${name} — ${sets}, ${String(week.won)} won`;
}
