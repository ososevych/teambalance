import { STAR_THRESHOLDS } from "../core/constants.js";
import { MAX_STARS } from "../core/stars.js";
import type { RatingPoint } from "../core/types.js";

/**
 * The rating curve: exact rating against the star bands drawn as zones behind
 * it, one point per set (variant A of #31, premise 5 of the dashboard map).
 *
 * Rendered as inline SVG at a measured pixel width rather than a scaled
 * viewBox, so stroke weights and type stay honest at any screen size.
 *
 * Zone colours are an **ordinal ramp** — one hue, light to dark as the band
 * rises. Not the Codeforces rainbow, which the palette validator failed twice:
 * `#808080` sits below the chroma floor (it reads gray because it is gray) and
 * `#03A89E` lands at 2.88:1 against the light surface, under the 3:1 minimum.
 * The bands are ordered, so an ordered ramp also states something true.
 */

export interface ChartOptions {
  width: number;
  height: number;
  /** Draw a marker per point. Turned off when points get too dense to read. */
  dots?: boolean;
}

const PAD = { top: 12, right: 46, bottom: 30, left: 44 };

export interface ChartGeometry {
  /** Pixel position of a point, for placing the tooltip. */
  at: (index: number) => { x: number; y: number };
  width: number;
  height: number;
}

export interface RenderedChart {
  svg: string;
  geometry: ChartGeometry;
}

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** Sessions as contiguous runs of points, for separators and labels. */
interface Run {
  label: string;
  from: number;
  to: number;
}

export const runsOf = (curve: RatingPoint[]): Run[] => {
  const runs: Run[] = [];
  curve.forEach((point, index) => {
    const last = runs[runs.length - 1];
    if (last && curve[last.from]?.sessionId === point.sessionId) last.to = index;
    else runs.push({ label: point.sessionLabel, from: index, to: index });
  });
  return runs;
};

export function renderChart(curve: RatingPoint[], seed: number, options: ChartOptions): RenderedChart {
  const { width: W, height: H } = options;
  const dots = options.dots ?? true;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  const values = curve.map((p) => p.rating).concat([seed]);
  const lo = Math.min(...values) - 45;
  const hi = Math.max(...values) + 45;

  const y = (value: number): number => PAD.top + innerH - ((value - lo) / (hi - lo)) * innerH;
  const x = (index: number): number =>
    curve.length <= 1 ? PAD.left + innerW / 2 : PAD.left + (index / (curve.length - 1)) * innerW;

  // Zone bands, clipped to the visible rating range.
  const edges = [Number.NEGATIVE_INFINITY, ...STAR_THRESHOLDS, Number.POSITIVE_INFINITY];
  let zones = "";
  for (let band = 0; band < MAX_STARS; band += 1) {
    const top = Math.min(hi, edges[band + 1] as number);
    const bottom = Math.max(lo, edges[band] as number);
    if (top <= bottom) continue;
    const yTop = y(top);
    const height = y(bottom) - yTop;
    zones += `<rect x="${PAD.left}" y="${yTop.toFixed(1)}" width="${innerW}" height="${height.toFixed(1)}" fill="var(--zone-${String(band + 1)})"/>`;
    if (height > 16) {
      zones += `<text class="zone-label" x="${W - PAD.right + 8}" y="${(yTop + height / 2 + 4).toFixed(1)}">${String(band + 1)}★</text>`;
    }
  }

  // Threshold lines: the boundary a badge argues about has to be visible.
  let thresholds = "";
  for (const threshold of STAR_THRESHOLDS) {
    if (threshold <= lo || threshold >= hi) continue;
    const ty = y(threshold).toFixed(1);
    thresholds += `<line class="threshold" x1="${PAD.left}" x2="${W - PAD.right}" y1="${ty}" y2="${ty}"/>`;
    thresholds += `<text class="axis" x="${PAD.left - 7}" y="${(y(threshold) + 3.5).toFixed(1)}" text-anchor="end">${String(threshold)}</text>`;
  }

  const runs = runsOf(curve);
  let sessions = "";
  runs.forEach((run, index) => {
    if (index > 0) {
      const boundary = ((x(run.from - 1) + x(run.from)) / 2).toFixed(1);
      sessions += `<line class="separator" x1="${boundary}" x2="${boundary}" y1="${PAD.top}" y2="${PAD.top + innerH}"/>`;
    }
    // Drop labels when they would collide rather than overlap them.
    const room = innerW / runs.length;
    if (room > 44) {
      const centre = ((x(run.from) + x(run.to)) / 2).toFixed(1);
      const label = room < 80 ? run.label.replace(/^\w+\s/, "") : run.label;
      sessions += `<text class="axis" x="${centre}" y="${String(H - 9)}" text-anchor="middle">${esc(label)}</text>`;
    }
  });

  const path = curve
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`)
    .join(" ");

  const markers = dots
    ? curve
        .map((p, i) => `<circle class="dot" cx="${x(i).toFixed(1)}" cy="${y(p.rating).toFixed(1)}" r="4.2"/>`)
        .join("")
    : "";

  // Selective direct labels: the last point only. Never one per point.
  const last = curve[curve.length - 1];
  const endLabel = last
    ? `<text class="end-label" x="${(x(curve.length - 1) - 7).toFixed(1)}" y="${(y(last.rating) - 11).toFixed(1)}" text-anchor="end">${String(last.rating)}</text>`
    : "";

  // Hover targets, tiled edge to edge so there are no dead zones: each runs to
  // the midpoint of its neighbours, rather than being a fixed width centred on
  // the point, which left gaps whenever spacing exceeded that width.
  //
  // `fill="transparent"` is NOT decoration. An SVG rect with no fill paints
  // BLACK, and these cover the entire plot — omitting it rendered the chart as
  // opaque bars, which is exactly what shipped. Transparent still receives
  // pointer events; `fill="none"` would not.
  const hits = curve
    .map((_, i) => {
      const left = i === 0 ? PAD.left : (x(i - 1) + x(i)) / 2;
      const right = i === curve.length - 1 ? PAD.left + innerW : (x(i) + x(i + 1)) / 2;
      return `<rect class="hit" data-index="${String(i)}" fill="transparent" x="${left.toFixed(1)}" y="${String(PAD.top)}" width="${Math.max(0, right - left).toFixed(1)}" height="${String(innerH)}"/>`;
    })
    .join("");

  return {
    svg: `<svg class="chart" width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}" role="img" aria-label="Rating after each set, with star bands as zones">
      ${zones}${thresholds}${sessions}
      <path class="curve" d="${path}"/>
      ${markers}${endLabel}
      <line class="crosshair" x1="0" x2="0" y1="${PAD.top}" y2="${PAD.top + innerH}" opacity="0"/>
      ${hits}
    </svg>`,
    geometry: { at: (i) => ({ x: x(i), y: y((curve[i] as RatingPoint).rating) }), width: W, height: H },
  };
}
