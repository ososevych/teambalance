/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { mateMapFrame, mateNameWidth, renderMateMap, shortName, type MateMapTie } from "./mateMap.js";
import { pairKey } from "../core/mates.js";

const subject = { name: "Oleksii S.", setsPlayed: 20 };

/** `n` mates with evenly descending shares, so every tie strength is covered. */
const ladder = (n: number, of = 20): MateMapTie[] =>
  Array.from({ length: n }, (_, i) => {
    const together = of - i;
    return { id: `p${String(i)}`, name: `Player ${String(i)}`, together, share: together / of, openable: true };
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
    expect(mateMapFrame(10, 520).width).toBeGreaterThan(mateMapFrame(3, 520).width);
  });

  it("never exceeds the room available", () => {
    for (const available of [240, 300, 340, 420, 520]) {
      expect(mateMapFrame(10, available).width).toBeLessThanOrEqual(available);
    }
  });

  it("stops growing once the layout has the room it needs", () => {
    // A wider card is not a fuller picture, only a wider margin.
    expect(mateMapFrame(10, 2000).width).toBe(mateMapFrame(10, 480).width);
  });

  it("keeps a floor that fits the subject's own disc and labels", () => {
    expect(mateMapFrame(1, 520).width).toBeGreaterThanOrEqual(300);
  });

  it("holds the ratio a radial layout can actually fill", () => {
    const { width, height } = mateMapFrame(10, 520);
    expect(width / height).toBeCloseTo(1.3, 1);
  });
});

describe("the connection map's layout", () => {
  // The whole point of the two-phase solver. Swept across every count the UI
  // can ask for, both frames, and share profiles that cluster differently.
  for (const [frame, available, count] of [
    ["desktop", 520, 10],
    ["cramped desktop", 420, 10],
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
        // The flat case: no radial ordering to help, so separation does it all.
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
      const svg = parse(renderMateMap(ladder(n), subject, { ...mateMapFrame(n, 520), count: n }).svg);
      expect(collisions(svg), `${String(n)} mates`).toEqual([]);
    }
  });

  it("is deterministic: the same ties always draw the same map", () => {
    const once = renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg;
    const twice = renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg;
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
    // What one session looks like: seven mates but only three distinct shares,
    // so the nodes land on three rings. They must still reach the rim and
    // still not collide.
    const thin: MateMapTie[] = [6, 6, 6, 2, 2, 2, 2].map((together, i) => ({
      id: `p${String(i)}`,
      name: ["Denis B.", "Marek", "Mikita L.", "Yura", "Maria Sz.", "Vadim", "Ilya M."][i] as string,
      together,
      share: together / 6,
      openable: true,
    }));
    const { width: W, height: H } = mateMapFrame(thin.length, 520);
    const svg = parse(renderMateMap(thin, subject, { width: W, height: H, count: thin.length }).svg);
    expect(collisions(svg)).toEqual([]);
    expect(outOfFrame(svg, W, H)).toEqual([]);
    const spread = marksOf(svg).map((m) => outwardness(m, W, H));
    expect(Math.max(...spread)).toBeGreaterThan(0.8);
  });

  it("settles identical ties at one middle distance rather than stretching them apart", () => {
    // Nothing for radius to say, so it should not invent a difference.
    const flat = ladder(8).map((t) => ({ ...t, together: 6, share: 0.55 }));
    const [W, H] = [480, 369];
    const marks = marksOf(parse(renderMateMap(flat, subject, { width: W, height: H, count: 8 }).svg));
    const spread = marks.map((m) => outwardness(m, W, H));
    expect(Math.max(...spread) - Math.min(...spread)).toBeLessThan(0.45);
    // ...and not hugging the subject either.
    expect(Math.min(...spread)).toBeGreaterThan(0.3);
  });

  it("draws a bigger disc and a heavier link for a stronger tie", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg);
    const discs = [...svg.querySelectorAll(".mate-disc")].map((c) => Number(c.getAttribute("r")));
    const widths = [...svg.querySelectorAll(".mate-link")].map((l) => Number(l.getAttribute("stroke-width")));
    expect(discs[0]).toBeGreaterThan(discs[9] as number);
    expect(widths[0]).toBeGreaterThan(widths[9] as number);
  });

  it("scales distance to the strongest tie, so a weak pool still spreads", () => {
    // Nobody shares more than a fifth of the subject's sets, yet the strongest
    // still sits innermost — otherwise every mate would pile on the rim.
    const weak = ladder(6).map((t, i) => ({ ...t, together: 4 - i, share: (4 - i) / 20 }));
    const svg = parse(renderMateMap(weak, subject, { width: 860, height: 460, count: 6 }).svg);
    const marks = marksOf(svg);
    const from = (m: Mark): number => Math.hypot(m.disc.x - 430, m.disc.y - 230);
    expect(from(marks[0] as Mark)).toBeLessThan(from(marks[5] as Mark));
  });

  it("pulls a clique together, which is the whole reason for this shape", () => {
    // Three of the ten always play together; the rest do not play with anyone
    // in particular. The trio must end up closer to each other than to the
    // field, or the chart is just a ranking drawn in a circle.
    const ties = ladder(10).map((t) => ({ ...t, together: 10, share: 0.5 }));
    const trio = ["p0", "p1", "p2"];
    const peers = new Map<string, number>();
    for (const a of trio) for (const b of trio) if (a < b) peers.set(pairKey(a, b), 1);

    const svg = parse(
      renderMateMap(ties, subject, { width: 860, height: 460, count: 10, peers }).svg,
    );
    const at = new Map(
      [...svg.querySelectorAll(".mate-node")].map((node, i) => {
        const c = node.querySelector(".mate-disc") as SVGCircleElement;
        return [ties[i]!.id, { x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) }];
      }),
    );
    const gap = (a: string, b: string): number =>
      Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y);

    const within = [gap("p0", "p1"), gap("p0", "p2"), gap("p1", "p2")];
    const outside = trio.flatMap((a) =>
      ties.filter((t) => !trio.includes(t.id)).map((t) => gap(a, t.id)),
    );
    const mean = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / xs.length;
    expect(mean(within)).toBeLessThan(mean(outside));
  });

  it("draws the ties among the mates, so a clump is visible as one", () => {
    const peers = new Map([[pairKey("p0", "p1"), 0.9]]);
    const svg = parse(renderMateMap(ladder(4), subject, { width: 860, height: 460, count: 4, peers }).svg);
    expect(svg.querySelectorAll(".mate-peer")).toHaveLength(1);
  });

  it("leaves out a tie among mates too weak to mean anything", () => {
    const peers = new Map([[pairKey("p0", "p1"), 0.1]]);
    const svg = parse(renderMateMap(ladder(4), subject, { width: 860, height: 460, count: 4, peers }).svg);
    expect(svg.querySelectorAll(".mate-peer")).toHaveLength(0);
  });

  it("shows only as many mates as it was asked for", () => {
    const { shown, svg } = renderMateMap(ladder(10), subject, { width: 340, height: 520, count: 6 });
    expect(shown).toHaveLength(6);
    expect(parse(svg).querySelectorAll(".mate-node")).toHaveLength(6);
  });

  it("names the subject and their set count in the middle", () => {
    const svg = parse(renderMateMap(ladder(4), subject, { width: 860, height: 460, count: 4 }).svg);
    expect(svg.querySelector(".mate-ego-name")?.textContent).toBe("Oleksii S.");
    expect(svg.querySelector(".mate-ego-sub")?.textContent).toBe("20 sets");
  });

  it("says so rather than drawing an empty frame when there are no mates", () => {
    const svg = parse(renderMateMap([], subject, { width: 860, height: 460, count: 10 }).svg);
    expect(svg.querySelectorAll(".mate-node")).toHaveLength(0);
    expect(svg.querySelector(".mate-empty")?.textContent).toMatch(/no sets played/i);
  });

  it("abbreviates a long name the way the roster already writes them", () => {
    expect(shortName("Aleksandra Pietrzykowska")).toBe("Aleksandra P.");
    expect(shortName("Maria Sz.")).toBe("Maria Sz.");
    expect(shortName("Yura")).toBe("Yura");
    // One very long word has no initial to fall back on.
    expect(shortName("Konstantinopolitanskiy")).toBe("Konstantinopo…");
  });

  it("keeps the full name where it is read out, and only shortens what is drawn", () => {
    const long = [{ id: "x", name: "Aleksandra Pietrzykowska", together: 5, share: 0.25, openable: true }];
    const svg = parse(renderMateMap(long, subject, { width: 860, height: 460, count: 1 }).svg);
    expect(svg.querySelector(".mate-name")?.textContent).toBe("Aleksandra P.");
    expect(svg.querySelector(".mate-node title")?.textContent).toContain("Aleksandra Pietrzykowska");
    expect(svg.querySelector(".mate-node")?.getAttribute("aria-label")).toContain("Aleksandra Pietrzykowska");
  });

  it("makes each mate a link to their own profile", () => {
    const svg = parse(renderMateMap(ladder(6), subject, { width: 480, height: 369, count: 6 }).svg);
    const nodes = [...svg.querySelectorAll(".mate-node")] as SVGElement[];
    expect(nodes.map((n) => n.dataset.player)).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
    for (const node of nodes) {
      expect(node.classList.contains("openable")).toBe(true);
      expect(node.getAttribute("role")).toBe("button");
      expect(node.getAttribute("aria-label")).toMatch(/^Open /);
    }
  });

  it("does not link a mate with no profile to open", () => {
    // A deactivated player still appears — their sets still replay — but the
    // pool holds no row for them, so the node must not look like a link.
    const gone = ladder(4).map((t, i) => (i === 2 ? { ...t, openable: false } : t));
    const svg = parse(renderMateMap(gone, subject, { width: 480, height: 369, count: 4 }).svg);
    const nodes = [...svg.querySelectorAll(".mate-node")] as SVGElement[];
    expect(nodes[2]!.dataset.player).toBeUndefined();
    expect(nodes[2]!.classList.contains("openable")).toBe(false);
    expect(nodes[2]!.getAttribute("role")).toBe("img");
    // It still says who they are and how much you played together.
    expect(nodes[2]!.getAttribute("aria-label")).toContain("Player 2");
    expect(nodes[2]!.getAttribute("aria-label")).not.toMatch(/^Open /);
    // The others are unaffected.
    expect(nodes[0]!.dataset.player).toBe("p0");
  });

  it("escapes a name that could otherwise close a tag", () => {
    const nasty = [{ id: "x", name: `</text><script>bad()</script>`, together: 5, share: 0.25, openable: true }];
    const { svg } = renderMateMap(nasty, subject, { width: 860, height: 460, count: 1 });
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;/text&gt;");
  });
});

describe("the figures behind each tie", () => {
  it("are not drawn into the resting view", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg);
    // Present in the markup, but no plate is open and no DRAWN label carries a
    // figure. `<title>` is excluded deliberately: it is accessible text rather
    // than something painted, and it is supposed to hold the numbers so the
    // information is never pointer-only.
    expect(svg.querySelectorAll(".mate-detail")).toHaveLength(10);
    expect(svg.querySelectorAll(".mate-detail.on")).toHaveLength(0);
    const drawn = [...svg.querySelectorAll(".mate-name")].map((n) => n.textContent ?? "").join(" ");
    expect(drawn).not.toMatch(/\d+%/);
    expect(drawn).toContain("Player 0");
  });

  it("read as sets and a share once revealed", () => {
    const svg = parse(renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg);
    expect(svg.querySelector('[data-detail="0"]')?.textContent?.trim()).toBe("20 sets · 100%");
  });

  it("say “1 set” rather than “1 sets”", () => {
    const one = [{ id: "x", name: "Solo", together: 1, share: 0.05, openable: true }];
    const svg = parse(renderMateMap(one, subject, { width: 860, height: 460, count: 1 }).svg);
    expect(svg.querySelector('[data-detail="0"]')?.textContent?.trim()).toBe("1 set · 5%");
  });

  it("stay inside the frame, wherever the node ended up", () => {
    for (const [W, H, count] of [
      [860, 460, 10],
      [340, 520, 6],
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
    // The bug the rating chart shipped once: an SVG shape with no fill paints
    // BLACK, and the hit targets here are circles laid over the disc and the
    // name. Anything relying on the default would blot out the mark it covers.
    const svg = parse(renderMateMap(ladder(10), subject, { width: 860, height: 460, count: 10 }).svg);
    for (const hit of svg.querySelectorAll(".mate-hit")) {
      expect(hit.getAttribute("fill")).toBe("transparent");
    }
    // Links are strokes, so they must not fill their own path either.
    for (const link of svg.querySelectorAll(".mate-link")) {
      expect(link.getAttribute("d")).toBeTruthy();
      expect(link.tagName.toLowerCase()).toBe("path");
    }
  });

  it("are reachable without a pointer: every node is focusable and titled", () => {
    const svg = parse(renderMateMap(ladder(6), subject, { width: 860, height: 460, count: 6 }).svg);
    for (const node of svg.querySelectorAll(".mate-node")) {
      expect(node.getAttribute("tabindex")).toBe("0");
      expect(node.querySelector("title")?.textContent).toMatch(/\d+%/);
      expect(node.getAttribute("aria-label")).toMatch(/sets together/);
    }
  });
});
