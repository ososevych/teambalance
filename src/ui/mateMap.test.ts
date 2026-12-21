/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { mateMapFrame, mateNameWidth, renderMateMap, shortName, type MateMapTie } from "./mateMap.js";

const subject = { name: "Oleksii S.", setsPlayed: 20, winsPlayed: 10 };

/** `n` mates with evenly descending shares and varied win-rates. */
const ladder = (n: number, of = 20): MateMapTie[] =>
  Array.from({ length: n }, (_, i) => {
    const together = Math.max(1, of - i);
    const won = Math.min(together, Math.max(0, Math.round(together * (0.25 + (i % 5) * 0.17))));
    return {
      id: `p${String(i)}`,
      name: `Player ${String(i)}`,
      together,
      share: together / of,
      won,
      winRate: won / together,
      openable: true,
    };
  });

const parse = (svg: string): SVGSVGElement => {
  document.body.innerHTML = svg;
  return document.querySelector("svg") as SVGSVGElement;
};

interface Mark {
  who: string;
  /** The disc. */
  disc: { x: number; y: number; r: number };
  /** The name's drawn extent, from its real font-size and centre. */
  name: { x0: number; x1: number; y0: number; y1: number };
}

/**
 * Rebuild what is actually drawn from the SVG.
 *
 * The font size is read off the element rather than restated here, so the test
 * measures the type that ships. The padding the solver adds is deliberately
 * NOT reproduced — this asserts the thing that matters (no two marks overlap),
 * not the solver's internal bookkeeping.
 */
const marksOf = (svg: SVGSVGElement): Mark[] =>
  [...svg.querySelectorAll(".mate-node")].map((node) => {
    const circle = node.querySelector(".mate-disc") as SVGCircleElement;
    const text = node.querySelector(".mate-name") as SVGTextElement;
    const who = text.textContent ?? "";
    const px = Number(/font-size:\s*([\d.]+)px/.exec(text.getAttribute("style") ?? "")?.[1]);
    expect(px, "the name carries its own font-size").toBeGreaterThan(0);
    const tx = Number(text.getAttribute("x"));
    const ty = Number(text.getAttribute("y"));
    const w = mateNameWidth(who);
    return {
      who,
      disc: {
        x: Number(circle.getAttribute("cx")),
        y: Number(circle.getAttribute("cy")),
        r: Number(circle.getAttribute("r")),
      },
      name: { x0: tx - w / 2, x1: tx + w / 2, y0: ty - px * 0.8, y1: ty + px * 0.25 },
    };
  });

const rectsOverlap = (a: Mark["name"], b: Mark["name"]): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** A disc as the box that bounds it, so one comparison covers both marks. */
const discBox = (d: Mark["disc"]): Mark["name"] => ({
  x0: d.x - d.r,
  x1: d.x + d.r,
  y0: d.y - d.r,
  y1: d.y + d.r,
});

const collisions = (svg: SVGSVGElement): string[] => {
  const marks = marksOf(svg);
  const bad: string[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    for (let j = i + 1; j < marks.length; j += 1) {
      const a = marks[i] as Mark;
      const b = marks[j] as Mark;
      if (rectsOverlap(a.name, b.name)) bad.push(`names ${a.who} / ${b.who}`);
      if (rectsOverlap(discBox(a.disc), discBox(b.disc))) bad.push(`discs ${a.who} / ${b.who}`);
      if (rectsOverlap(a.name, discBox(b.disc))) bad.push(`name ${a.who} over disc ${b.who}`);
      if (rectsOverlap(b.name, discBox(a.disc))) bad.push(`name ${b.who} over disc ${a.who}`);
    }
  }
  return bad;
};

const outOfFrame = (svg: SVGSVGElement, w: number, h: number): string[] =>
  marksOf(svg)
    .filter((m) => m.name.x0 < 0 || m.name.x1 > w || m.name.y0 < 0 || m.name.y1 > h)
    .map((m) => m.who);

describe("the frame the map asks for", () => {
  it("grows with the number of mates, because few nodes cannot fill a big box", () => {
    expect(mateMapFrame(10, 660).width).toBeGreaterThan(mateMapFrame(3, 660).width);
  });

  it("never exceeds the room available", () => {
    for (const available of [240, 300, 340, 420, 520, 660]) {
      expect(mateMapFrame(10, available).width).toBeLessThanOrEqual(available);
    }
  });

  it("stops growing once the layout has the room it needs", () => {
    expect(mateMapFrame(10, 2000).width).toBe(mateMapFrame(10, 660).width);
  });

  it("keeps a floor that fits the subject's own disc and labels", () => {
    expect(mateMapFrame(1, 660).width).toBeGreaterThanOrEqual(320);
  });

  it("holds the ratio a radial layout can actually fill", () => {
    const { width, height } = mateMapFrame(10, 660);
    expect(width / height).toBeCloseTo(1.38, 1);
  });
});

describe("the connection map's layout", () => {
  for (const [frame, available, count] of [
    ["desktop", 660, 10],
    ["cramped desktop", 440, 10],
    ["phone", 340, 6],
    ["narrowest phone", 280, 6],
  ] as const) {
    const { width: W, height: H } = mateMapFrame(count, available);
    describe(`in the ${frame} frame (${String(W)}x${String(H)})`, () => {
      it("never overlaps two labels or two discs", () => {
        const svg = parse(renderMateMap(ladder(count), subject, { width: W, height: H, count }).svg);
        expect(collisions(svg)).toEqual([]);
      });

      it("keeps every label inside the frame", () => {
        const svg = parse(renderMateMap(ladder(count), subject, { width: W, height: H, count }).svg);
        expect(outOfFrame(svg, W, H)).toEqual([]);
      });

      it("survives a pool where every tie is equally strong", () => {
        const flat = ladder(count).map((t) => ({ ...t, together: 10, share: 0.5 }));
        const svg = parse(renderMateMap(flat, subject, { width: W, height: H, count }).svg);
        expect(collisions(svg)).toEqual([]);
        expect(outOfFrame(svg, W, H)).toEqual([]);
      });

      it("survives names far longer than any disc", () => {
        const long = ladder(count).map((t, i) => ({ ...t, name: `Aleksandra Pietrzykowska ${String(i)}` }));
        const svg = parse(renderMateMap(long, subject, { width: W, height: H, count }).svg);
        expect(collisions(svg)).toEqual([]);
      });
    });
  }

  it("never overlaps at any count from one to ten", () => {
    for (let n = 1; n <= 10; n += 1) {
      const svg = parse(renderMateMap(ladder(n), subject, { ...mateMapFrame(n, 660), count: n }).svg);
      expect(collisions(svg), `${String(n)} mates`).toEqual([]);
    }
  });

  it("is deterministic: the same ties always draw the same map", () => {
    const once = renderMateMap(ladder(10), subject, { width: 660, height: 478, count: 10 }).svg;
    const twice = renderMateMap(ladder(10), subject, { width: 660, height: 478, count: 10 }).svg;
    expect(once).toBe(twice);
  });
});

describe("what the connection map encodes", () => {
  /**
   * How far out a node sits, as a fraction of the reach on its own axis.
   *
   * Measured against the ellipse rather than as raw pixels, because the frame
   * is not square and the layout spreads per axis to fill it: two equal ties
   * can be different numbers of pixels from the centre while sitting the same
   * fraction of the way to the rim, which is what the geometry encodes.
   */
  const outwardness = (m: Mark, W: number, H: number): number =>
    Math.hypot((m.disc.x - W / 2) / (W / 2), (m.disc.y - H / 2) / (H / 2));

  it("puts the strongest tie nearest the centre and the weakest at the rim", () => {
    const [W, H] = [480, 369];
    const marks = marksOf(parse(renderMateMap(ladder(10), subject, { width: W, height: H, count: 10 }).svg));
    const ranked = marks.map((m) => outwardness(m, W, H));
    // Player 0 is the strongest tie and Player 9 the weakest.
    expect(ranked[0]).toBeLessThan(ranked[9] as number);
    // And the trend holds overall, not just at the ends.
    const firstHalf = ranked.slice(0, 5).reduce((s, v) => s + v, 0) / 5;
    const secondHalf = ranked.slice(5).reduce((s, v) => s + v, 0) / 5;
    expect(firstHalf).toBeLessThan(secondHalf);
  });

  it("uses the whole radial range even when every share is similar", () => {
    // A well-mixed pool: shares bunched between 0.50 and 0.56. Scaled against
    // the maximum these would all read as ~1 and pile onto the inner edge.
    const bunched = ladder(10).map((t, i) => ({ ...t, together: 11 - i, share: 0.5 + i * 0.006 }));
    const [W, H] = [480, 369];
    const marks = marksOf(parse(renderMateMap(bunched, subject, { width: W, height: H, count: 10 }).svg));
    const spread = marks.map((m) => outwardness(m, W, H));
    expect(Math.max(...spread) - Math.min(...spread)).toBeGreaterThan(0.3);
  });

  it("spreads mates who share only a handful of distinct counts", () => {
    const thin: MateMapTie[] = [6, 6, 6, 2, 2, 2, 2].map((together, i) => ({
      id: `p${String(i)}`,
      name: ["Denis B.", "Marek", "Mikita L.", "Yura", "Maria Sz.", "Vadim", "Ilya M."][i] as string,
      together,
      share: together / 6,
      won: Math.ceil(together / 2),
      winRate: Math.ceil(together / 2) / together,
      openable: true,
    }));
    const { width: W, height: H } = mateMapFrame(thin.length, 660);
    const svg = parse(renderMateMap(thin, subject, { width: W, height: H, count: thin.length }).svg);
    expect(collisions(svg)).toEqual([]);
    expect(outOfFrame(svg, W, H)).toEqual([]);
    const spread = marksOf(svg).map((m) => outwardness(m, W, H));
    expect(Math.max(...spread)).toBeGreaterThan(0.75);
  });

  it("settles identical ties at one middle distance rather than stretching them apart", () => {
    const flat = ladder(8).map((t) => ({ ...t, together: 6, share: 0.55 }));
    const [W, H] = [620, 450];
    const marks = marksOf(parse(renderMateMap(flat, subject, { width: W, height: H, count: 8 }).svg));
    const spread = marks.map((m) => outwardness(m, W, H));
    expect(Math.max(...spread) - Math.min(...spread)).toBeLessThan(0.45);
    expect(Math.min(...spread)).toBeGreaterThan(0.3);
  });

  it("draws a bigger disc and a heavier link for a stronger tie", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 660, height: 478, count: 10 }).svg);
    const discs = [...svg.querySelectorAll(".mate-disc")].map((c) => Number(c.getAttribute("r")));
    const widths = [...svg.querySelectorAll(".mate-link")].map((l) => Number(l.getAttribute("stroke-width")));
    expect(discs[0]).toBeGreaterThan(discs[9] as number);
    expect(widths[0]).toBeGreaterThan(widths[9] as number);
  });

  it("scales distance to the strongest tie, so a weak pool still spreads", () => {
    const weak = ladder(6).map((t, i) => ({ ...t, together: Math.max(1, 4 - i), share: Math.max(1, 4 - i) / 20 }));
    const svg = parse(renderMateMap(weak, subject, { width: 660, height: 478, count: 6 }).svg);
    const marks = marksOf(svg);
    const from = (m: Mark): number => Math.hypot(m.disc.x - 330, m.disc.y - 239);
    expect(from(marks[0] as Mark)).toBeLessThan(from(marks[5] as Mark));
  });

  it("encodes win-rate tiers, progress rings, and orbit shells without peer clutter", () => {
    const varied: MateMapTie[] = [
      { id: "hi", name: "Yura", together: 9, share: 0.45, won: 8, winRate: 8 / 9, openable: true },
      { id: "mid", name: "Mikita L.", together: 12, share: 0.6, won: 6, winRate: 0.5, openable: true },
      { id: "lo", name: "Maria Sz.", together: 16, share: 0.8, won: 6, winRate: 6 / 16, openable: true },
    ];
    const svg = parse(renderMateMap(varied, subject, { width: 660, height: 478, count: 3 }).svg);
    expect(svg.querySelectorAll(".mate-orbit")).toHaveLength(3);
    expect(svg.querySelectorAll(".mate-peer")).toHaveLength(0);
    const nodes = [...svg.querySelectorAll(".mate-node")];
    expect(nodes[0]!.classList.contains("tier-win")).toBe(true);
    expect(nodes[1]!.classList.contains("tier-even")).toBe(true);
    expect(nodes[2]!.classList.contains("tier-loss")).toBe(true);
    expect(nodes[0]!.querySelector(".mate-wr-text")?.textContent).toBe("89%");
    expect(nodes[1]!.querySelector(".mate-wr-text")?.textContent).toBe("50%");
    expect(nodes[2]!.querySelector(".mate-wr-text")?.textContent).toBe("38%");
  });

  it("places teammates clockwise from 12 o'clock in descending order of frequency", () => {
    const [W, H] = [660, 478];
    const svg = parse(renderMateMap(ladder(6), subject, { width: W, height: H, count: 6 }).svg);
    const marks = marksOf(svg);
    // Angle clockwise from 12 o'clock in [0, 2π), shifted slightly so 12 o'clock
    // doesn't wrap around 0/2π if nudged a degree left by separation.
    const cwAngle = (m: Mark): number => {
      const a = Math.atan2(m.disc.y - H / 2, m.disc.x - W / 2) + Math.PI / 2 + 0.25;
      return ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    };
    const angles = marks.map(cwAngle);
    for (let i = 1; i < angles.length; i += 1) {
      expect(angles[i]).toBeGreaterThan(angles[i - 1] as number);
    }
  });

  it("shows only as many mates as it was asked for", () => {
    const { shown, svg } = renderMateMap(ladder(10), subject, { width: 340, height: 420, count: 6 });
    expect(shown).toHaveLength(6);
    expect(parse(svg).querySelectorAll(".mate-node")).toHaveLength(6);
  });

  it("names the subject, their win average, and their set count in the middle", () => {
    const svg = parse(renderMateMap(ladder(4), subject, { width: 660, height: 478, count: 4 }).svg);
    expect(svg.querySelector(".mate-ego-name")?.textContent).toBe("Oleksii S.");
    expect(svg.querySelector(".mate-ego-sub")?.textContent).toBe("20 sets");
    expect(svg.querySelector(".mate-ego-avg")?.textContent).toBe("50% avg");
  });

  it("says so rather than drawing an empty frame when there are no mates", () => {
    const svg = parse(renderMateMap([], subject, { width: 660, height: 478, count: 10 }).svg);
    expect(svg.querySelectorAll(".mate-node")).toHaveLength(0);
    expect(svg.querySelector(".mate-empty")?.textContent).toMatch(/no sets played/i);
  });

  it("abbreviates a long name the way the roster already writes them", () => {
    expect(shortName("Aleksandra Pietrzykowska")).toBe("Aleksandra P.");
    expect(shortName("Maria Sz.")).toBe("Maria Sz.");
    expect(shortName("Yura")).toBe("Yura");
    expect(shortName("Konstantinopolitanskiy")).toBe("Konstantinopo…");
  });

  it("keeps the full name where it is read out, and only shortens what is drawn", () => {
    const long: MateMapTie[] = [
      { id: "x", name: "Aleksandra Pietrzykowska", together: 5, share: 0.25, won: 3, winRate: 0.6, openable: true },
    ];
    const svg = parse(renderMateMap(long, subject, { width: 660, height: 478, count: 1 }).svg);
    expect(svg.querySelector(".mate-name")?.textContent).toBe("Aleksandra P.");
    expect(svg.querySelector(".mate-node title")?.textContent).toContain("Aleksandra Pietrzykowska");
    expect(svg.querySelector(".mate-node")?.getAttribute("aria-label")).toContain("Aleksandra Pietrzykowska");
  });

  it("makes each mate a link to their own profile", () => {
    const svg = parse(renderMateMap(ladder(6), subject, { width: 520, height: 390, count: 6 }).svg);
    const nodes = [...svg.querySelectorAll(".mate-node")] as SVGElement[];
    expect(nodes.map((n) => n.dataset.player)).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
    for (const node of nodes) {
      expect(node.classList.contains("openable")).toBe(true);
      expect(node.getAttribute("role")).toBe("button");
      expect(node.getAttribute("aria-label")).toMatch(/^Open /);
    }
  });

  it("does not link a mate with no profile to open", () => {
    const gone = ladder(4).map((t, i) => (i === 2 ? { ...t, openable: false } : t));
    const svg = parse(renderMateMap(gone, subject, { width: 520, height: 390, count: 4 }).svg);
    const nodes = [...svg.querySelectorAll(".mate-node")] as SVGElement[];
    expect(nodes[2]!.dataset.player).toBeUndefined();
    expect(nodes[2]!.classList.contains("openable")).toBe(false);
    expect(nodes[2]!.getAttribute("role")).toBe("img");
    expect(nodes[2]!.getAttribute("aria-label")).toContain("Player 2");
    expect(nodes[2]!.getAttribute("aria-label")).not.toMatch(/^Open /);
    expect(nodes[0]!.dataset.player).toBe("p0");
  });

  it("escapes a name that could otherwise close a tag", () => {
    const nasty: MateMapTie[] = [
      { id: "x", name: `</text><script>bad()</script>`, together: 5, share: 0.25, won: 2, winRate: 0.4, openable: true },
    ];
    const { svg } = renderMateMap(nasty, subject, { width: 660, height: 478, count: 1 });
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;/text&gt;");
  });
});

describe("the figures behind each tie", () => {
  it("keeps detail plates closed at rest while showing win% pill badges", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 660, height: 478, count: 10 }).svg);
    expect(svg.querySelectorAll(".mate-detail")).toHaveLength(10);
    expect(svg.querySelectorAll(".mate-detail.on")).toHaveLength(0);
    const drawnNames = [...svg.querySelectorAll(".mate-name")].map((n) => n.textContent ?? "").join(" ");
    expect(drawnNames).not.toMatch(/\d+%/);
    expect(drawnNames).toContain("Player 0");
    expect(svg.querySelectorAll(".mate-wr-text")).toHaveLength(10);
  });

  it("read as sets, share, and W-L win-rate once revealed", () => {
    const sample: MateMapTie[] = [
      { id: "p0", name: "Player 0", together: 20, share: 1, won: 14, winRate: 0.7, openable: true },
    ];
    const svg = parse(renderMateMap(sample, subject, { width: 660, height: 478, count: 1 }).svg);
    expect(svg.querySelector('[data-detail="0"]')?.textContent?.trim()).toBe("20 sets (100%) · 14W–6L (70%)");
  });

  it("say “1 set” rather than “1 sets”", () => {
    const one: MateMapTie[] = [
      { id: "x", name: "Solo", together: 1, share: 0.05, won: 1, winRate: 1, openable: true },
    ];
    const svg = parse(renderMateMap(one, subject, { width: 660, height: 478, count: 1 }).svg);
    expect(svg.querySelector('[data-detail="0"]')?.textContent?.trim()).toBe("1 set (5%) · 1W–0L (100%)");
  });

  it("stay inside the frame, wherever the node ended up", () => {
    for (const [W, H, count] of [
      [660, 478, 10],
      [340, 420, 6],
    ] as const) {
      const svg = parse(renderMateMap(ladder(count), subject, { width: W, height: H, count }).svg);
      for (const rect of svg.querySelectorAll(".mate-detail rect")) {
        const x = Number(rect.getAttribute("x"));
        const y = Number(rect.getAttribute("y"));
        const w = Number(rect.getAttribute("width"));
        const h = Number(rect.getAttribute("height"));
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(W);
        expect(y + h).toBeLessThanOrEqual(H);
      }
    }
  });

  it("gives every shape an explicit fill, so none of them paints black", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 660, height: 478, count: 10 }).svg);
    for (const hit of svg.querySelectorAll(".mate-hit")) {
      expect(hit.getAttribute("fill")).toBe("transparent");
    }
    for (const link of svg.querySelectorAll(".mate-link")) {
      expect(link.getAttribute("d")).toBeTruthy();
      expect(link.tagName.toLowerCase()).toBe("path");
      expect(link.getAttribute("fill")).toBe("none");
    }
  });

  it("are reachable without a pointer: every node is focusable and titled", () => {
    const svg = parse(renderMateMap(ladder(6), subject, { width: 660, height: 478, count: 6 }).svg);
    for (const node of svg.querySelectorAll(".mate-node")) {
      expect(node.getAttribute("tabindex")).toBe("0");
      expect(node.querySelector("title")?.textContent).toMatch(/\d+%/);
      expect(node.getAttribute("aria-label")).toMatch(/together/);
    }
  });
});
