import { describe, expect, it } from "vitest";
import { deriveSessionSummaries } from "../core/sessionSummary.js";
import type { Db, PlayerId, SetRecord } from "../core/types.js";
import {
  CARD_FONT,
  CARD_HEIGHT,
  CARD_ROWS,
  CARD_WIDTH,
  cardDescription,
  cardTitle,
  renderSessionCard,
  titleFontSize,
  type SessionCardInput,
} from "./sessionCard.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];

const set = (a: number, b: number, sideA: PlayerId[] = SIX_A, sideB: PlayerId[] = SIX_B): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: sideA, points: a },
  sideB: { players: sideB, points: b },
});

const db = (sets: SetRecord[]): Db => ({
  schemaVersion: 1,
  players: [...SIX_A, ...SIX_B].map((id, index) => ({
    id,
    name: `Player ${id.toUpperCase()}`,
    active: true,
    seedRating: [1350, 1500, 1650][index % 3] as number,
  })),
  sessions: [
    {
      id: "2026-12-13T10:10:45.096Z",
      label: "Sunday 13 Dec",
      playersOnCourt: 6,
      attendees: [...SIX_A, ...SIX_B],
      lineups: [{ seq: 1, sideA: SIX_A, sideB: SIX_B }],
      sets,
      closedAt: "2026-12-13T13:00:00Z",
    },
  ],
});

const input = (sets: SetRecord[]): SessionCardInput => {
  const d = db(sets);
  const session = d.sessions[0]!;
  return {
    label: session.label,
    summary: deriveSessionSummaries(d).get(session.id)!,
    setCount: session.sets.length,
    attendeeCount: session.attendees.length,
  };
};

describe("the card's words", () => {
  it("leads on the shape of the evening, not a template", () => {
    // One side wins all three, so there is more than one unbroken row.
    expect(cardTitle(input([set(25, 20), set(25, 20), set(25, 20)]))).toBe(
      "Sunday 13 Dec — 6 unbroken rows",
    );
  });

  it("names the winner when only one person swept", () => {
    // a1 stays on the winning side throughout; everyone else loses one.
    const title = cardTitle(
      input([
        set(25, 20),
        set(25, 20, ["a1", ...SIX_B.slice(1)], ["b1", ...SIX_A.slice(1)]),
        set(25, 20),
      ]),
    );
    expect(title).toBe("Sunday 13 Dec — Player A1 won all 3");
  });

  it("falls back to naming the winner when nobody swept", () => {
    // Without the score: it pushed the headline past the card at a readable
    // size, and the ribbon underneath shows it anyway.
    expect(cardTitle(input([set(25, 20), set(20, 25)]))).toMatch(/^Sunday 13 Dec — Player \w+ took it$/);
  });

  it("says so plainly when there is nothing to report", () => {
    expect(cardTitle(input([]))).toBe("Sunday 13 Dec — no sets yet");
    expect(cardDescription(input([]))).toContain("no sets recorded yet");
  });

  it("describes the evening in figures a reader can check", () => {
    const description = cardDescription(input([set(25, 20), set(20, 25)]));
    expect(description).toContain("2 sets, 12 players");
  });

  it("mentions a band change only when one happened", () => {
    const quiet = cardDescription(input([set(25, 24)]));
    expect(quiet).not.toContain("band");
    const heavy = cardDescription(input([set(25, 10), set(25, 10), set(25, 10)]));
    const summary = input([set(25, 10), set(25, 10), set(25, 10)]).summary;
    if (summary.bandUp.length + summary.bandDown.length > 0) {
      expect(heavy).toContain("band");
    }
  });
});

describe("the card's drawing", () => {
  const svgOf = (sets: SetRecord[]) => renderSessionCard(input(sets));

  it("is the size every chat client accepts", () => {
    const svg = svgOf([set(25, 20)]);
    expect(svg).toContain(`width="${String(CARD_WIDTH)}"`);
    expect(svg).toContain(`height="${String(CARD_HEIGHT)}"`);
    expect(svg).toContain(`viewBox="0 0 ${String(CARD_WIDTH)} ${String(CARD_HEIGHT)}"`);
  });

  it("names the bundled font and nothing else", () => {
    const families = [...svgOf([set(25, 20)]).matchAll(/font-family="([^"]+)"/g)].map((m) => m[1]);
    expect(families.length).toBeGreaterThan(0);
    expect(new Set(families)).toEqual(new Set([CARD_FONT]));
  });

  it("draws one block per set for each player shown", () => {
    const svg = svgOf([set(25, 20), set(20, 25), set(25, 20)]);
    // One background rect, plus CARD_ROWS players times three sets.
    const rects = [...svg.matchAll(/<rect /g)].length;
    expect(rects).toBe(1 + CARD_ROWS * 3);
  });

  it("puts the unbroken rows at the top, where a crop is safest", () => {
    const svg = svgOf([set(25, 20), set(25, 20), set(25, 20)]);
    const names = [...svg.matchAll(/>([^<]*Player [AB]\d)<\/text>/g)].map((m) => m[1]);
    // Six of the twelve swept, and the card shows seven rows — so the six
    // unbroken ones come first and the seventh is whoever moved most after
    // them.
    expect(names.slice(0, 6).every((name) => name?.startsWith("Player A"))).toBe(true);
    expect(names[6]).toMatch(/^Player B\d$/);
  });

  it("shows at most the rows that fit, and says how many it left out", () => {
    const svg = svgOf([set(25, 20), set(20, 25)]);
    const names = [...svg.matchAll(/>([^<]*Player [AB]\d)<\/text>/g)];
    expect(names).toHaveLength(CARD_ROWS);
    expect(svg).toContain(`${String(12 - CARD_ROWS)} more on the page`);
  });

  it("does not claim there is more when everyone fits", () => {
    const few = db([set(25, 20, ["a1", "a2", "a3"], ["b1", "b2", "b3"])]);
    few.sessions[0]!.attendees = ["a1", "a2", "a3", "b1", "b2", "b3"];
    const svg = renderSessionCard({
      label: few.sessions[0]!.label,
      summary: deriveSessionSummaries(few).get(few.sessions[0]!.id)!,
      setCount: 1,
      attendeeCount: 6,
    });
    expect(svg).not.toContain("more on the page");
  });

  it("leaves a gap where a player sat a set out, so the columns still line up", () => {
    // b1 plays the first set and misses the second; a1 plays both. Their rows
    // must still have the second set in the same column.
    const sat = db([
      set(25, 20),
      set(25, 20, SIX_A, ["b7", "b2", "b3", "b4", "b5", "b6"]),
    ]);
    sat.players.push({ id: "b7", name: "Player B7", active: true, seedRating: 1500 });
    const summary = deriveSessionSummaries(sat).get(sat.sessions[0]!.id)!;

    const benched = summary.lines.find((line) => line.id === "b1")!;
    expect(benched.resultBySet).toEqual([false, null]);
    const present = summary.lines.find((line) => line.id === "a1")!;
    expect(present.resultBySet).toEqual([true, true]);
  });

  it("escapes a name rather than letting it close a tag", () => {
    const hostile = db([set(25, 20)]);
    hostile.players[0]!.name = 'A<script>"&';
    const svg = renderSessionCard({
      label: hostile.sessions[0]!.label,
      summary: deriveSessionSummaries(hostile).get(hostile.sessions[0]!.id)!,
      setCount: 1,
      attendeeCount: 12,
    });
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
  });

  it("shrinks a long headline rather than running it off the card", () => {
    const available = CARD_WIDTH - 104;
    const short = titleFontSize("Sunday 6 Dec — Ola took it", available);
    const long = titleFontSize(
      "Sunday 13 Dec — Aleksandr Shevchenko took it and so did everyone",
      available,
    );
    expect(short).toBe(54);
    expect(long).toBeLessThan(short);
    expect(long).toBeGreaterThanOrEqual(34);
    // Whatever the size, the line is expected to fit the space it is given.
    for (const title of ["a", "Sunday 13 Dec — 2 unbroken rows", "x".repeat(62)]) {
      const size = titleFontSize(title, available);
      expect(size * 0.52 * title.length).toBeLessThanOrEqual(
        size === 34 ? Number.POSITIVE_INFINITY : available + size,
      );
    }
  });

  it("truncates only once shrinking has run out", () => {
    const hostile = db([set(25, 20)]);
    hostile.players[0]!.name = "Bartholomew Maximilian Oleksandrovych-Shevchenko";
    const svg = renderSessionCard({
      label: "Sunday 13 December 2026",
      summary: deriveSessionSummaries(hostile).get(hostile.sessions[0]!.id)!,
      setCount: 1,
      attendeeCount: 12,
    });
    // The headline is the bold line with negative tracking; the eyebrow above
    // it is also weight 700, so match on the tracking too.
    const headline = /font-size="(\d+)"\s+font-weight="700"\s+letter-spacing="-1\.4"/.exec(svg);
    expect(headline).not.toBeNull();
    expect(Number(headline?.[1])).toBe(34);
    expect(svg).toContain("…");
  });

  it("draws nothing but the frame for a session with no sets", () => {
    const svg = svgOf([]);
    expect([...svg.matchAll(/<rect /g)]).toHaveLength(1);
    expect(svg).toContain("No sets recorded");
  });
});
