import { pairKey, type MateTie } from "../core/mates.js";

/**
 * The connection map: a player in the middle, their closest mates around them,
 * the strongest ties nearest and brightest.
 *
 * Rendered as inline SVG at a **measured pixel width**, the same choice
 * `chart.ts` makes and for the same reason: a scaled viewBox shrinks its own
 * type with it, and 11px type inside a 940-wide box lands at about 4px on a
 * phone. Everything here is in real pixels, so a label is the size it says.
 *
 * ## What encodes what
 *
 * Tie strength drives distance from the centre, the link's width, and its
 * colour and glow. That is one magnitude on four channels rather than four
 * things to learn, and it is **sequential** — one hue, stepped by opacity over
 * the card, light to dark. Deliberately NOT the `--zone-*` ramp, which already
 * means star band on the rating chart; the same colours carrying a second
 * meaning on the same screen would be a collision.
 *
 * Distance is **relative**: the strongest mate always sits innermost, however
 * strong that tie actually is. Without that, a pool the balancer is doing its
 * job on — everyone at a similar share — collapses into a featureless ring.
 * The cost is that distance is comparative rather than absolute, which is why
 * the exact figures are one tap away on every node.
 *
 * ## Why mutual pull
 *
 * Mates also pull on each other, so a group who always play together lands as
 * a visible clump rather than three unrelated spokes. That shape is the point:
 * it is what a pool with a stuck trio looks like, and the balancer exists to
 * break those up. A healthy pool draws an even ring.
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
}

export interface MateMapOptions {
  width: number;
  height: number;
  /** How many mates to draw. Fewer on a narrow screen, where ten will not fit. */
  count: number;
  /**
   * Ties *between* the mates, keyed by `pairKey`, as a share of the subject's
   * sets. This is what pulls a clique together — without it the layout can
   * only know how close each mate is to the subject, which cannot tell an
   * inseparable trio from three unrelated spokes.
   */
  peers?: Map<string, number>;
}

export interface RenderedMateMap {
  svg: string;
  /** Mates actually drawn, in the order their `data-mate` indices refer to. */
  shown: MateMapTie[];
}

/**
 * The frame this many mates actually needs, capped to what is available.
 *
 * The layout has an intrinsic size: ten labelled names want about 480x370, and
 * a frame larger than that is not a fuller picture, only a wider margin —
 * measured fill drops from 86% at 480 wide to 66% at 736. Three mates in a
 * frame built for ten used 34% of it. So the caller asks for the size the
 * content wants rather than handing over whatever the card happens to be, and
 * the card is left to shrink around it.
 *
 * Given the room it wants, 1.3:1 is where the measurements settle: a radial
 * layout cannot fill a long box, because the corners are unreachable by
 * construction. Squeezed narrower than that, the frame turns taller in
 * proportion — when there is no width to spread into, stacking downwards is
 * the only room left, and holding 1.3:1 on a phone left six 13-character
 * names with nowhere to go.
 */
export function mateMapFrame(count: number, available: number): { width: number; height: number } {
  // The floor is the subject's own disc and its two lines of text plus one
  // ring around them. Below that the frame is too small to compose at all,
  // however few mates there are.
  const wanted = Math.max(300, 220 + count * 26);
  const width = Math.min(available, wanted);
  const ratio = Math.max(0.9, 1.3 * Math.min(1, width / wanted));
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
 * SVG has no cheap synchronous text metric and the layout has to settle before
 * anything is in the document, so these are estimates — calibrated to the two
 * faces at these sizes, and deliberately a shade generous, because the failure
 * that matters is two labels touching rather than a little extra air.
 *
 * The sizes are written into the elements inline rather than left to the
 * stylesheet **on purpose**. The whole no-overlap guarantee rests on the
 * estimate matching what is actually drawn, and a font-size living in a CSS
 * file is a font-size somebody will change without knowing a solver depends on
 * it. One number, one place.
 */
const NAME_PX = 11;
const META_PX = 10;
const widthOfName = (text: string): number => text.length * 6.25 + 6;
const widthOfMeta = (text: string): number => text.length * 5.9 + 14;

/**
 * Longest name the map will draw, in characters.
 *
 * Not cosmetic. Ten labels this wide is already most of the room a desktop
 * card has, and past it the layout becomes genuinely infeasible rather than
 * merely tight — there is no arrangement of ten 170px labels inside a 520px
 * frame, so the solver would run out of passes with two of them still
 * touching. Bounding the input is the fix; a cleverer solver cannot create
 * space that is not there.
 */
const NAME_MAX = 14;

/**
 * The name as the map draws it, abbreviated when it has to be.
 *
 * "Aleksandra Pietrzykowska" becomes "Aleksandra P." — which is how the roster
 * writes most names anyway, so this usually changes nothing. The full name is
 * always in the node's `<title>` and `aria-label`, so nothing is lost, only
 * shortened.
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
  // One very long word, or a first name already past the limit.
  return `${head.slice(0, NAME_MAX - 1)}…`;
}

/** Five steps of one hue. Index 0 is the faintest tie, 4 the strongest. */
const STEPS = [0.22, 0.38, 0.56, 0.76, 1] as const;
const stepOf = (t: number): number => Math.min(4, Math.max(0, Math.round(t * 4)));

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
  /** Strength relative to the strongest tie shown, 0..1. */
  t: number;
  r: number;
  /** The name as drawn — abbreviated if the full one is too wide. */
  label: string;
  meta: string;
  /** Where strength says this node belongs, before anything is separated. */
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

  /*
   * Radius spans the range of shares actually present, not the distance from
   * zero.
   *
   * Dividing by the strongest tie looks equivalent and is not. The shares in a
   * well-mixed pool are all similar — which is the balancer succeeding — and
   * against the maximum they all come out near 1, so every node lands on the
   * inner edge in a tight ring with the whole frame empty around it. Measured
   * across the range, the weakest is always at the rim and the strongest
   * always at the hole, so the radial range is fully used however compressed
   * the underlying numbers are.
   *
   * When the shares really are identical there is nothing for radius to say,
   * so they sit together at a settled middle distance rather than being
   * stretched apart by noise.
   */
  const peersOf = options.peers ?? new Map<string, number>();
  const between = (a: MateMapTie, b: MateMapTie): number => peersOf.get(pairKey(a.id, b.id)) ?? 0;

  const shares = shown.map((tie) => tie.share);
  const hi = Math.max(...shares);
  const lo = Math.min(...shares);
  const FLAT = 0.6;
  const outwardness = (share: number): number =>
    hi - lo < 1e-6 ? FLAT : Math.pow((hi - share) / (hi - lo), 0.85);

  /*
   * Reach is per AXIS, not a single radius.
   *
   * A circle sized by `min(W, H)` fits inside the frame and wastes everything
   * outside it: on an 860x460 card that left 218px of margin on one side and
   * 245px on the other, using 38% of the area — the map read as a small round
   * thing adrift in a wide box. Separate horizontal and vertical reach makes a
   * landscape card spread sideways and a portrait one spread down, so the
   * shape of the layout follows the shape of the space.
   *
   * The consequence to be honest about: equal ties now sit on a common
   * ELLIPSE rather than a common circle, so two of them can be different
   * numbers of pixels from the centre. What the geometry encodes is the
   * fraction of the way out to the rim, which is what the eye reads anyway on
   * a non-square frame, and the exact figures are a tap away regardless.
   */
  const reachX = W / 2 - 4;
  const reachY = H / 2 - 4;

  /*
   * Angle comes from WHO PLAYS WITH WHOM; radius comes from strength.
   *
   * Splitting the two is what lets the chart say two things at once. The
   * mates are walked greedily — start at the strongest tie, then repeatedly
   * take whoever plays most with the last one placed — and that order is laid
   * out evenly round the circle, so a clique ends up angularly adjacent and
   * reads as a clump while each member keeps the distance its own tie earned.
   *
   * It also fixes the frame. Assigning angles in STRENGTH order ties radius to
   * direction and draws a spiral: one side bulges while the other tucks in,
   * 64px of margin against 127px. A clique walk is unrelated to strength, so
   * the correlation disappears as a side effect.
   *
   * With no peer information to walk, there is nothing to cluster by, and the
   * golden angle is the fallback: successive ranks land nowhere near each
   * other, which is the standard way to fill an annulus evenly.
   */
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));

  const angleOf = (() => {
    const n = shown.length;
    if (peersOf.size === 0 || n < 3) {
      return (i: number): number => i * GOLDEN - Math.PI / 2;
    }
    const remaining = shown.map((_, i) => i).slice(1);
    const walk = [0];
    while (remaining.length > 0) {
      const last = shown[walk[walk.length - 1] as number] as MateMapTie;
      let pick = 0;
      let strongest = -1;
      remaining.forEach((candidate, at) => {
        const w = peersOf.get(pairKey(last.id, (shown[candidate] as MateMapTie).id)) ?? 0;
        if (w > strongest) {
          strongest = w;
          pick = at;
        }
      });
      walk.push(remaining.splice(pick, 1)[0] as number);
    }
    /** Where each mate sits in the walk, so angles follow the clustering. */
    const slot = new Map(walk.map((node, position) => [node, position]));
    return (i: number): number => ((slot.get(i) ?? i) / n) * Math.PI * 2 - Math.PI / 2;
  })();

  const egoMeta = `${String(subject.setsPlayed)} ${subject.setsPlayed === 1 ? "set" : "sets"}`;
  const ego: Box = {
    x: cx,
    y: cy,
    fixed: true,
    halfW: Math.max(30, widthOfName(subject.name) / 2, widthOfMeta(egoMeta) / 2) + 6,
    top: 32,
    bot: 62,
  };

  /*
   * The hole in the middle is sized to what it has to clear — the subject's
   * disc and its two lines of text — and not to a fraction of the reach.
   *
   * As a fraction it inherited the frame's shape, so on a wide card the
   * nearest mate sat 179px out horizontally to clear a disc 46px wide: a broad
   * empty ring around the centre that made the whole map look sparse. Measured
   * against the thing it is avoiding, the hole is as small as it can be and
   * the ties that matter most sit closest to the person they belong to.
   */
  const innerX = ego.halfW + 46;
  const innerY = ego.bot + 26;

  const nodes: Node[] = shown.map((tie, i) => {
    // 1 at the strongest tie shown, 0 at the weakest: what drives disc size,
    // link weight and colour step. Radius uses `out`, its complement.
    const out = outwardness(tie.share);
    const t = 1 - out;
    const r = 9 + t * 7;
    const meta = `${String(tie.together)} ${tie.together === 1 ? "set" : "sets"} · ${String(Math.round(tie.share * 100))}%`;
    const angle = angleOf(i);
    const anchorX = cx + Math.cos(angle) * (innerX + (reachX - innerX) * out);
    const anchorY = cy + Math.sin(angle) * (innerY + (reachY - innerY) * out);
    const label = shortName(tie.name);
    return {
      tie,
      t,
      r,
      label,
      meta,
      anchorX,
      anchorY,
      // Sized to the disc and the NAME. The figures are revealed on demand and
      // carry their own plate, so reserving room for them would spread the
      // resting layout out for nothing.
      halfW: Math.max(r, widthOfName(label) / 2) + 6,
      top: r + 4,
      bot: r + 17,
      x: anchorX,
      y: anchorY,
    };
  });

  const clamp = (b: Box): void => {
    b.x = Math.max(b.halfW + 4, Math.min(W - b.halfW - 4, b.x));
    b.y = Math.max(b.top + 4, Math.min(H - b.bot - 4, b.y));
  };

  /**
   * Push two overlapping label boxes apart.
   *
   * Preference is the axis of least penetration — the smaller correction, so
   * the layout settles rather than oscillating. But a box pinned against the
   * frame cannot move that way: the clamp undoes the push every pass and the
   * pair stalls, still overlapping. So each axis is tried only if the frame can
   * absorb it, cheaper first, and the whole move goes to whichever box is free
   * when the other is pinned.
   */
  const shove = (
    lo: Box,
    hi: Box,
    gap: number,
    axis: "x" | "y",
    loEdge: (b: Box) => number,
    hiEdge: (b: Box) => number,
  ): boolean => {
    const d = gap / 2 + 0.5;
    const dLo = lo.fixed === true ? 0 : hi.fixed === true ? d * 2 : d;
    const dHi = hi.fixed === true ? 0 : lo.fixed === true ? d * 2 : d;
    if (lo.fixed !== true && lo[axis] - dLo < loEdge(lo)) return false;
    if (hi.fixed !== true && hi[axis] + dHi > hiEdge(hi)) return false;
    lo[axis] -= dLo;
    hi[axis] += dHi;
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

    // Both axes pinned: nudge whichever box is free so a stalled pair drifts
    // apart over successive passes instead of sitting on top of each other.
    const free = a.fixed === true ? b : a;
    const other = a.fixed === true ? a : b;
    free.y += (free.y <= other.y ? -1 : 1) * 4;
    clamp(free);
    return true;
  };


  // Phase one: soft forces place each node roughly where it belongs.
  for (let step = 0; step < 420; step += 1) {
    for (const p of nodes) {
      let fx = 0;
      let fy = 0;
      // Toward where strength says it belongs. A pull to a POINT rather than
      // to a distance from the centre, because the target now lies on an
      // ellipse and a scalar radius cannot express one.
      fx += (p.anchorX - p.x) * 0.09;
      fy += (p.anchorY - p.y) * 0.09;

      // The radial direction here, used to keep the clumping force off it.
      const rlx = p.x - cx;
      const rly = p.y - cy;
      const rl = Math.hypot(rlx, rly) || 1;
      const ux = rlx / rl;
      const uy = rly / rl;
      for (const q of nodes) {
        if (q === p) continue;
        const ex = p.x - q.x;
        const ey = p.y - q.y;
        const ed = Math.hypot(ex, ey) || 1;
        const need = p.halfW + q.halfW;
        fx += (ex / ed) * ((need * need * 0.5) / (ed * ed)) * 2.4;
        fy += (ey / ed) * ((need * need * 0.5) / (ed * ed)) * 2.4;
        /*
         * Clique attraction, TANGENTIALLY only.
         *
         * Radius carries tie strength and angle carries nothing, so clustering
         * belongs on the angle: clique members slide round towards each other
         * and keep the distance their own strength earned. Pulling along the
         * straight line between them instead drags both inward, and in a pool
         * with as many inseparable pairs as this one that collapsed the entire
         * map into a mid-band — the weakest tie sat 0.65 of the way out when
         * it should have been at the rim, so half the frame went unused and
         * radius stopped meaning anything.
         */
        const w = between(p.tie, q.tie);
        if (w > 0) {
          let ax = -(ex / ed);
          let ay = -(ey / ed);
          const radial = ax * ux + ay * uy;
          ax -= radial * ux;
          ay -= radial * uy;
          fx += ax * w * 3.2;
          fy += ay * w * 3.2;
        }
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

  // Phase two: hard separation only, and nothing after it, so the guarantee
  // that no two labels overlap cannot be undone by a later force.
  for (let pass = 0; pass < 400; pass += 1) {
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

  const links = nodes
    .map((p, i) => {
      const stepped = STEPS[stepOf(p.t)] as number;
      const w = 1 + p.t * 4.5;
      const len = Math.hypot(p.x - cx, p.y - cy) * 1.1;
      return `<path class="mate-link" data-link="${String(i)}" d="M${one(cx)},${one(cy)} L${one(p.x)},${one(p.y)}"
        stroke-width="${one(w)}"
        style="--tie:${stepped.toFixed(2)};--len:${String(Math.round(len))};--d:${(i * 0.06).toFixed(2)}s;--glow:${one(1 + p.t * 7)}px"/>`;
    })
    .join("");

  // Ties among the mates themselves, drawn thin and recessive: they are the
  // context that makes a clump legible as a clump, not the subject of the
  // chart. Below the threshold they are noise, so they are left out.
  const peerLines = nodes
    .flatMap((p, i) =>
      nodes.slice(i + 1).map((q) => {
        const w = between(p.tie, q.tie);
        if (w < 0.25) return "";
        return `<line class="mate-peer" x1="${one(p.x)}" y1="${one(p.y)}" x2="${one(q.x)}" y2="${one(q.y)}" stroke-width="${one(0.5 + w * 1.6)}"/>`;
      }),
    )
    .join("");

  const discs = nodes
    .map(
      (p, i) =>
        `<g class="mate-node${p.tie.openable ? " openable" : ""}" data-mate="${String(i)}"${
          p.tie.openable ? ` data-player="${esc(p.tie.id)}"` : ""
        } tabindex="0" role="${p.tie.openable ? "button" : "img"}"
           aria-label="${esc(
             p.tie.openable
               ? `Open ${p.tie.name} — ${p.meta} of your sets together`
               : `${p.tie.name}, ${p.meta} of your sets together`,
           )}"
           style="--d:${(i * 0.06 + 0.25).toFixed(2)}s">
          <title>${esc(`${p.tie.name} — ${p.meta}`)}</title>
          <circle class="mate-disc" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(p.r)}" style="--tie:${(STEPS[stepOf(p.t)] as number).toFixed(2)}"/>
          <text class="mate-name" x="${one(p.x)}" y="${one(p.y + p.r + 13)}" text-anchor="middle" style="font-size:${String(NAME_PX)}px">${esc(p.label)}</text>
          <circle class="mate-hit" fill="transparent" cx="${one(p.x)}" cy="${one(p.y)}" r="${one(Math.max(22, p.r + 13))}"/>
        </g>`,
    )
    .join("");

  // Figure plates, in their own layer so an open one is never painted under a
  // disc. Below the name, flipped above when the frame runs out, nudged
  // sideways rather than allowed to hang off the edge.
  const plates = nodes
    .map((p, i) => {
      const w = widthOfMeta(p.meta);
      const h = 19;
      let y = p.y + p.r + 19;
      if (y + h > H - 2) y = p.y - p.r - 6 - h;
      const x = Math.max(2, Math.min(W - w - 2, p.x - w / 2));
      return `<g class="mate-detail" data-detail="${String(i)}" aria-hidden="true">
        <rect x="${one(x)}" y="${one(y)}" width="${one(w)}" height="${String(h)}" rx="6"/>
        <text x="${one(x + w / 2)}" y="${one(y + 13.2)}" text-anchor="middle" style="font-size:${String(META_PX)}px">${esc(p.meta)}</text>
      </g>`;
    })
    .join("");

  const egoGroup = `<g class="mate-ego">
      <circle class="mate-ego-ring" cx="${String(cx)}" cy="${String(cy)}" r="30"/>
      <circle class="mate-ego-disc" cx="${String(cx)}" cy="${String(cy)}" r="26"/>
      <text class="mate-ego-initials" x="${String(cx)}" y="${String(cy + 5)}" text-anchor="middle">${esc(initialsOf(subject.name))}</text>
      <text class="mate-ego-name" x="${String(cx)}" y="${String(cy + 48)}" text-anchor="middle">${esc(subject.name)}</text>
      <text class="mate-ego-sub" x="${String(cx)}" y="${String(cy + 63)}" text-anchor="middle">${esc(egoMeta)}</text>
    </g>`;

  return {
    svg: `<svg class="mate-map" width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}"
       role="img" aria-label="${esc(`Who ${subject.name} plays with most, closest first`)}">
      <g class="mate-peers">${peerLines}</g>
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
