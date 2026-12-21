import type { MateTie } from "../core/mates.js";

/**
 * The Orbital Astrolabe connection map: a player at the core, their closest
 * teammates orbiting around them.
 *
 * Rendered as inline SVG at a **measured pixel width**, so labels stay crisp
 * and legible at real pixel sizes on both desktop and phones.
 *
 * ## What encodes what
 *
 * - **Frequency** (sets played together as a share of the subject's sets)
 *   drives orbital proximity to the centre, curved filament thickness, and
 *   avatar medallion size. Distance is relative across the mates shown so even
 *   a well-mixed pool spreads cleanly across the orbits.
 * - **Win-rate together** drives the circular progress ring around each avatar,
 *   the floating percentage badge, and the filament/glow color tier
 *   (winning >55%, balanced ~50%, tough <45%).
 *
 * Peer-to-peer links between other teammates are intentionally omitted so the
 * view stays breathable and focused on who *this* player plays and wins with.
 */

export interface MateMapTie extends MateTie {
  name: string;
  /**
   * Whether this mate has a profile to open.
   *
   * A deactivated player still appears on the map — their past sets keep
   * replaying, so they really were your mate — but the pool holds no row for
   * them, so their node must not pretend to be a link that goes nowhere.
   */
  openable: boolean;
}

export interface MateMapSubject {
  name: string;
  /** Denominator behind every share, and the caption's own figure. */
  setsPlayed: number;
  /** Sets the subject won overall, used for the core badge and HUD lift. */
  winsPlayed?: number;
}

export interface MateMapOptions {
  width: number;
  height: number;
  /** How many mates to draw. Fewer on a narrow screen, where ten will not fit. */
  count: number;
}

export interface RenderedMateMap {
  svg: string;
  /** Mates actually drawn, in the order their `data-mate` indices refer to. */
  shown: MateMapTie[];
}

/**
 * The frame this many mates needs, capped to what is available.
 *
 * Scales from compact phone widths up to a generous 660px astrolabe on desktop
 * so avatar medallions, progress rings, and name plates have crisp breathing
 * room without overflowing the 760px dashboard column.
 */
export function mateMapFrame(count: number, available: number): { width: number; height: number } {
  const wanted = Math.max(320, 320 + count * 34);
  const width = Math.min(available, wanted);
  const ratio = Math.max(0.86, 1.38 * Math.min(1, width / wanted));
  return { width, height: Math.round(width / ratio) };
}

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();

/**
 * Type sizes and the per-character widths the layout estimates from.
 *
 * Written inline on the SVG elements so the collision solver and the painted
 * type always agree.
 */
const NAME_PX = 11;
const META_PX = 10;
const widthOfName = (text: string): number => text.length * 6.25 + 8;
const widthOfMeta = (text: string): number => text.length * 5.8 + 16;

/** Longest name the map will draw, in characters. */
const NAME_MAX = 14;

/**
 * The name as the map draws it, abbreviated when it has to be.
 *
 * Full names stay in `<title>` and `aria-label`.
 */
export function shortName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= NAME_MAX) return trimmed;
  const [first, ...rest] = trimmed.split(/\s+/);
  const head = first ?? trimmed;
  const next = rest[0];
  if (next !== undefined) {
    const abbreviated = `${head} ${next.slice(0, 1).toUpperCase()}.`;
    if (abbreviated.length <= NAME_MAX) return abbreviated;
  }
  return `${head.slice(0, NAME_MAX - 1)}…`;
}

export type WinTier = "win" | "even" | "loss";

export function winTierOf(winRate: number): WinTier {
  if (winRate >= 0.56) return "win";
  if (winRate >= 0.45) return "even";
  return "loss";
}

interface Box {
  x: number;
  y: number;
  halfW: number;
  top: number;
  bot: number;
  fixed?: boolean;
}

interface Node extends Box {
  tie: MateMapTie;
  /** Frequency strength relative to the mates shown, 0..1. */
  t: number;
  /** Avatar disc radius. */
  r: number;
  /** Win-rate color tier. */
  tier: WinTier;
  /** Drawn name (shortened if needed). */
  label: string;
  /** Detailed figure string revealed on hover/tap/focus. */
  meta: string;
  /** Compact win-rate percentage label (e.g. "89%"). */
  winPct: string;
  anchorX: number;
  anchorY: number;
}

export function renderMateMap(
  ties: MateMapTie[],
  subject: MateMapSubject,
  options: MateMapOptions,
): RenderedMateMap {
  const { width: W, height: H } = options;
  const cx = W / 2;
  const cy = H / 2;
  const shown = ties.slice(0, Math.max(0, options.count));

  if (shown.length === 0) {
    return {
      svg: `<svg class="mate-map" width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}" role="img" aria-label="No mates to show yet">
        <text class="mate-empty" x="${String(cx)}" y="${String(cy)}" text-anchor="middle">No sets played yet, so there is nobody to show.</text>
      </svg>`,
      shown,
    };
  }

  const shares = shown.map((tie) => tie.share);
  const hi = Math.max(...shares);
  const lo = Math.min(...shares);
  const FLAT = 0.56;
  const outwardness = (share: number): number =>
    hi - lo < 1e-6 ? FLAT : Math.pow((hi - share) / (hi - lo), 0.85);

  const reachX = W / 2 - 14;
  const reachY = H / 2 - 14;

  // Arrange mates clockwise starting at 12 o'clock in descending order of
  // frequency (closest / most played first), breaking equal set counts by
  // higher win-rate together. This creates a smooth outward spiral that reads
  // naturally around the clock.
  const angleOrder = shown
    .map((tie, i) => ({ i, tie }))
    .sort((a, b) => b.tie.together - a.tie.together || b.tie.winRate - a.tie.winRate || a.i - b.i);
  const slotOf = new Map(angleOrder.map((entry, pos) => [entry.i, pos]));
  const angleOf = (i: number): number => {
    const n = shown.length;
    const pos = slotOf.get(i) ?? i;
    return (pos / n) * Math.PI * 2 - Math.PI / 2;
  };

  const compact = W < 400;
  const egoR = compact ? 24 : 28;
  const egoMeta = `${String(subject.setsPlayed)} ${subject.setsPlayed === 1 ? "set" : "sets"}`;
  const overallWinPct =
    subject.winsPlayed !== undefined && subject.setsPlayed > 0
      ? `${String(Math.round((subject.winsPlayed / subject.setsPlayed) * 100))}% avg`
      : egoMeta;

  const ego: Box = {
    x: cx,
    y: cy,
    fixed: true,
    halfW: Math.max(egoR + 10, widthOfName(subject.name) / 2 + 4),
    top: egoR + 12,
    bot: egoR + 34,
  };

  const innerX = Math.min(reachX * 0.58, ego.halfW + (compact ? 26 : 44));
  const innerY = Math.min(reachY * 0.58, ego.bot + (compact ? 14 : 22));

  const nodes: Node[] = shown.map((tie, i) => {
    const out = outwardness(tie.share);
    const t = 1 - out;
    const r = compact ? 12 + t * 4.5 : 14 + t * 6;
    const losses = Math.max(0, tie.together - tie.won);
    const sharePct = Math.round(tie.share * 100);
    const wrPct = Math.round(tie.winRate * 100);
    const setWord = tie.together === 1 ? "set" : "sets";
    const meta = `${String(tie.together)} ${setWord} (${String(sharePct)}%) · ${String(tie.won)}W–${String(losses)}L (${String(wrPct)}%)`;
    const angle = angleOf(i);
    const anchorX = cx + Math.cos(angle) * (innerX + (reachX - innerX) * out);
    const anchorY = cy + Math.sin(angle) * (innerY + (reachY - innerY) * out);
    const label = shortName(tie.name);
    const badgeReach = r + 18;
    return {
      tie,
      t,
      r,
      tier: winTierOf(tie.winRate),
      label,
      meta,
      winPct: `${String(wrPct)}%`,
      anchorX,
      anchorY,
      halfW: Math.max(badgeReach, widthOfName(label) / 2 + 4),
      top: r + 10,
      bot: r + 21,
      x: anchorX,
      y: anchorY,
    };
  });

  const clamp = (b: Box): void => {
    b.x = Math.max(b.halfW + 4, Math.min(W - b.halfW - 4, b.x));
    b.y = Math.max(b.top + 4, Math.min(H - b.bot - 4, b.y));
  };

  const shove = (
    loBox: Box,
    hiBox: Box,
    gap: number,
    axis: "x" | "y",
    loEdge: (b: Box) => number,
    hiEdge: (b: Box) => number,
  ): boolean => {
    const d = gap / 2 + 0.5;
    const dLo = loBox.fixed === true ? 0 : hiBox.fixed === true ? d * 2 : d;
    const dHi = hiBox.fixed === true ? 0 : loBox.fixed === true ? d * 2 : d;
    if (loBox.fixed !== true && loBox[axis] - dLo < loEdge(loBox)) return false;
    if (hiBox.fixed !== true && hiBox[axis] + dHi > hiEdge(hiBox)) return false;
    loBox[axis] -= dLo;
    hiBox[axis] += dHi;
    return true;
  };

  const separate = (a: Box, b: Box): boolean => {
    const ox = a.halfW + b.halfW - Math.abs(a.x - b.x);
    if (ox <= 0) return false;
    const oy = Math.min(a.y + a.bot, b.y + b.bot) - Math.max(a.y - a.top, b.y - b.top);
    if (oy <= 0) return false;

    const onX = (): boolean =>
      shove(a.x <= b.x ? a : b, a.x <= b.x ? b : a, ox, "x", (p) => p.halfW + 4, (p) => W - p.halfW - 4);
    const onY = (): boolean =>
      shove(a.y <= b.y ? a : b, a.y <= b.y ? b : a, oy, "y", (p) => p.top + 4, (p) => H - p.bot - 4);

    if (ox < oy) {
      if (onX()) return true;
      if (onY()) return true;
    } else {
      if (onY()) return true;
      if (onX()) return true;
    }

    const free = a.fixed === true ? b : a;
    const other = a.fixed === true ? a : b;
    free.y += (free.y <= other.y ? -1 : 1) * 4;
    clamp(free);
    return true;
  };

  // Phase one: soft orbital gravity pulls each node toward its target shell
  // while keeping mates evenly spaced.
  for (let step = 0; step < 360; step += 1) {
    for (const p of nodes) {
      let fx = (p.anchorX - p.x) * 0.11;
      let fy = (p.anchorY - p.y) * 0.11;
      for (const q of nodes) {
        if (q === p) continue;
        const ex = p.x - q.x;
        const ey = p.y - q.y;
        const ed = Math.hypot(ex, ey) || 1;
        const need = p.halfW + q.halfW;
        fx += (ex / ed) * ((need * need * 0.45) / (ed * ed)) * 2.2;
        fy += (ey / ed) * ((need * need * 0.45) / (ed * ed)) * 2.2;
      }
      p.x += fx * 0.1;
      p.y += fy * 0.1;
      clamp(p);
    }
    for (let n = 0; n < 2; n += 1) {
      for (const p of nodes) {
        separate(ego, p);
        clamp(p);
      }
    }
  }

  // Phase two: hard separation pass so no two discs or labels ever overlap.
  for (let pass = 0; pass < 420; pass += 1) {
    let hit = false;
    for (let i = 0; i < nodes.length; i += 1) {
      if (separate(ego, nodes[i] as Node)) hit = true;
      for (let j = i + 1; j < nodes.length; j += 1) {
        if (separate(nodes[i] as Node, nodes[j] as Node)) hit = true;
      }
    }
    for (const p of nodes) clamp(p);
    if (!hit) break;
  }

  const one = (v: number): string => v.toFixed(1);

  // Three concentric elliptical orbit shells marking frequency bands.
  const orbitSpecs = [
    { frac: 0.18, label: compact ? "" : "Frequent" },
    { frac: 0.56, label: compact ? "" : "Regular" },
    { frac: 0.94, label: compact ? "" : "Occasional" },
  ];
  const orbits = orbitSpecs
    .map(({ frac, label }) => {
      const rx = innerX + (reachX - innerX) * frac;
      const ry = innerY + (reachY - innerY) * frac;
      return `<ellipse class="mate-orbit" cx="${one(cx)}" cy="${one(cy)}" rx="${one(rx)}" ry="${one(ry)}" fill="none"/>${
        label
          ? `<text class="mate-orbit-label" x="${one(cx + rx - 5)}" y="${one(cy - 5)}" text-anchor="end">${label}</text>`
          : ""
      }`;
    })
    .join("");

  // Curved gravitational arcs from subject core to each teammate.
  const links = nodes
    .map((p, i) => {
      const sw = 1.5 + p.t * 3.8;
      const perpX = -(p.y - cy) * 0.12;
      const perpY = (p.x - cx) * 0.12;
      const qx = (cx + p.x) / 2 + perpX;
      const qy = (cy + p.y) / 2 + perpY;
      const d = `M${one(cx)},${one(cy)} Q${one(qx)},${one(qy)} ${one(p.x)},${one(p.y)}`;
      const len = Math.hypot(p.x - cx, p.y - cy) * 1.15;
      const delay = (i * 0.05).toFixed(2);
      return `<g class="mate-link-group tier-${p.tier}" data-link="${String(i)}">
          <path class="mate-link-aura" d="${d}" fill="none" stroke-width="${one(sw + 5)}" style="--tie:${(0.08 + p.t * 0.1).toFixed(2)}"/>
          <path class="mate-link" data-link-path="${String(i)}" d="${d}" fill="none" stroke-width="${one(sw)}"
            style="--tie:${(0.38 + p.t * 0.56).toFixed(2)};--len:${String(Math.round(len))};--d:${delay}s"/>
        </g>`;
    })
    .join("");

  // Avatar medallions with circular win-rate progress rings and floating win% pills.
  const discs = nodes
    .map((p, i) => {
      const ringR = p.r + 3.4;
      const circ = 2 * Math.PI * ringR;
      const winDash = circ * p.tie.winRate;
      const badgeW = p.winPct.length >= 4 ? 34 : 28;
      const badgeX = Math.min(W - badgeW - 2, p.x + p.r - 8);
      const badgeY = Math.max(2, p.y - p.r - 7);
      const nameW = widthOfName(p.label);
      const delay = (i * 0.05 + 0.2).toFixed(2);
      return `<g class="mate-node tier-${p.tier}${p.tie.openable ? " openable" : ""}" data-mate="${String(i)}"${
        p.tie.openable ? ` data-player="${esc(p.tie.id)}"` : ""
      } tabindex="0" role="${p.tie.openable ? "button" : "img"}"
         aria-label="${esc(
           p.tie.openable
             ? `Open ${p.tie.name} — ${p.meta} together`
             : `${p.tie.name}, ${p.meta} together`,
         )}"
         style="--d:${delay}s">
        <title>${esc(`${p.tie.name} — ${p.meta}`)}</title>
        <circle class="mate-halo" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(p.r + 6.5)}"/>
        <circle class="mate-ring-track" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(ringR)}" fill="none"/>
        <circle class="mate-ring" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(ringR)}" fill="none"
          stroke-dasharray="${one(winDash)} ${one(circ)}"
          transform="rotate(-90 ${one(p.x)} ${one(p.y)})"/>
        <circle class="mate-disc" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(p.r)}"/>
        <text class="mate-initials" x="${one(p.x)}" y="${one(p.y + 3.8)}" text-anchor="middle">${esc(initialsOf(p.tie.name))}</text>
        <rect class="mate-wr-pill" x="${one(badgeX)}" y="${one(badgeY)}" width="${String(badgeW)}" height="14" rx="7"/>
        <text class="mate-wr-text" x="${one(badgeX + badgeW / 2)}" y="${one(badgeY + 10.2)}" text-anchor="middle">${esc(p.winPct)}</text>
        <rect class="mate-name-bg" x="${one(p.x - nameW / 2)}" y="${one(p.y + p.r + 5)}" width="${one(nameW)}" height="16" rx="6"/>
        <text class="mate-name" x="${one(p.x)}" y="${one(p.y + p.r + 16)}" text-anchor="middle" style="font-size:${String(NAME_PX)}px">${esc(p.label)}</text>
        <circle class="mate-hit" fill="transparent" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(Math.max(22, p.r + 14))}"/>
      </g>`;
    })
    .join("");

  // Figure plates revealed on hover/tap/focus, clamped inside the frame.
  const plates = nodes
    .map((p, i) => {
      const w = Math.min(W - 8, widthOfMeta(p.meta));
      const h = 21;
      let y = p.y + p.r + 22;
      if (y + h > H - 2) y = Math.max(2, p.y - p.r - 8 - h);
      const x = Math.max(4, Math.min(W - w - 4, p.x - w / 2));
      return `<g class="mate-detail tier-${p.tier}" data-detail="${String(i)}" aria-hidden="true">
        <rect x="${one(x)}" y="${one(y)}" width="${one(w)}" height="${String(h)}" rx="7"/>
        <text x="${one(x + w / 2)}" y="${one(y + 14)}" text-anchor="middle" style="font-size:${String(META_PX)}px">${esc(p.meta)}</text>
      </g>`;
    })
    .join("");

  const egoGroup = `<g class="mate-ego">
      <circle class="mate-ego-pulse" cx="${one(cx)}" cy="${one(cy)}" r="${one(egoR + 9)}" fill="none"/>
      <circle class="mate-ego-ring" cx="${one(cx)}" cy="${one(cy)}" r="${one(egoR + 3.5)}" fill="none"/>
      <circle class="mate-ego-disc" cx="${one(cx)}" cy="${one(cy)}" r="${one(egoR)}"/>
      <text class="mate-ego-initials" x="${one(cx)}" y="${one(cy - 1)}" text-anchor="middle">${esc(initialsOf(subject.name))}</text>
      <text class="mate-ego-avg" x="${one(cx)}" y="${one(cy + 12)}" text-anchor="middle">${esc(overallWinPct)}</text>
      <text class="mate-ego-name" x="${one(cx)}" y="${one(cy + egoR + 18)}" text-anchor="middle">${esc(subject.name)}</text>
      <text class="mate-ego-sub" x="${one(cx)}" y="${one(cy + egoR + 31)}" text-anchor="middle">${esc(egoMeta)}</text>
    </g>`;

  return {
    svg: `<svg class="mate-map" width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}"
       role="img" aria-label="${esc(`Who ${subject.name} plays with most and win-rate together`)}">
      <defs>
        <radialGradient id="mate-orb-bg" cx="50%" cy="50%" r="58%">
          <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.14"/>
          <stop offset="65%" stop-color="var(--accent)" stop-opacity="0.03"/>
          <stop offset="100%" stop-color="var(--surface-2)" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect class="mate-bg" width="${String(W)}" height="${String(H)}" fill="url(#mate-orb-bg)"/>
      <g class="mate-axes" aria-hidden="true">
        <line x1="${one(cx)}" y1="12" x2="${one(cx)}" y2="${one(H - 12)}"/>
        <line x1="14" y1="${one(cy)}" x2="${one(W - 14)}" y2="${one(cy)}"/>
      </g>
      <g class="mate-orbits" aria-hidden="true">${orbits}</g>
      <g class="mate-links">${links}</g>
      ${discs}
      ${egoGroup}
      <g class="mate-details">${plates}</g>
    </svg>`,
    shown,
  };
}

/** Exported so the layout tests can rebuild a node's box from the rendered
 *  SVG and assert that no two of them overlap. */
export { widthOfName as mateNameWidth, widthOfMeta as mateMetaWidth };
