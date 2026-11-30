/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { buildModel, ladderViewHtml, mountChart, profileHtml } from "./dashboard.js";
// `?raw` is declared by vite/client, so the bundle's own sources can be
// inspected without pulling in Node types.
import entrySrc from "../dashboard.ts?raw";
import viewSrc from "./dashboard.ts?raw";
import chartSrc from "./chart.ts?raw";
import readSrc from "../storage/publicRead.ts?raw";
// config.ts is shared with the organizer app, so whatever it exports lands in
// the chunk both pages load. It belongs in the boundary check for that reason.
import configSrc from "../config.ts?raw";
import pageHtml from "../../dashboard.html?raw";
import type { PublicDb } from "../storage/publicRead.js";
import type { Db, SetRecord } from "../core/types.js";

const SIX_A = ["a1", "a2", "a3", "a4", "a5", "a6"];
const SIX_B = ["b1", "b2", "b3", "b4", "b5", "b6"];

const set = (a: number, b: number): SetRecord => ({
  lineupSeq: 1,
  sideA: { players: SIX_A, points: a },
  sideB: { players: SIX_B, points: b },
});

const db = (sets: SetRecord[], closed = true): Db => ({
  schemaVersion: 1,
  players: [...SIX_A, ...SIX_B].map((id, index) => ({
    id,
    name: `Player ${id.toUpperCase()}`,
    active: true,
    seedRating: [1350, 1500, 1650][index % 3] as number,
  })),
  sessions: [
    {
      id: "2026-11-29",
      label: "Sun 29 Nov",
      playersOnCourt: 6,
      attendees: [...SIX_A, ...SIX_B],
      lineups: [{ seq: 1, sideA: SIX_A, sideB: SIX_B }],
      sets,
      closedAt: closed ? "2026-11-29T13:00:00Z" : null,
    },
  ],
});

const loaded = (d: Db): PublicDb => ({ db: d, source: "api", fetchedAt: new Date("2026-11-29T13:05:00Z") });
const model = (d: Db) => buildModel(loaded(d));

describe("the ladder", () => {
  it("ranks every active player by rating, strongest first", () => {
    const m = model(db([set(25, 20), set(25, 12)]));
    const ratings = m.rows.map((row) => row.standing.rating);
    expect(ratings).toEqual([...ratings].sort((x, y) => y - x));
    expect(m.rows).toHaveLength(12);
  });

  it("leaves deactivated players out", () => {
    const d = db([set(25, 20)]);
    d.players[0]!.active = false;
    expect(model(d).rows.map((r) => r.id)).not.toContain("a1");
  });

  it("renders a row per player, with the rating shown", () => {
    const m = model(db([set(25, 20)]));
    document.body.innerHTML = ladderViewHtml(m);
    expect(document.querySelectorAll("tr.row")).toHaveLength(12);
    // ADR 0003 reversed the hidden-rating invariant: the number is the point.
    expect(document.body.textContent).toContain(String(m.rows[0]!.standing.rating));
  });

  it("says nothing about a live session when none is open", () => {
    document.body.innerHTML = ladderViewHtml(model(db([set(25, 20)])));
    expect(document.querySelector(".live")).toBeNull();
  });

  it("announces an in-progress session, and that the numbers will move", () => {
    // Premise 9: visible, but labelled — a rating mid-evening is unsettled.
    document.body.innerHTML = ladderViewHtml(model(db([set(25, 20)], false)));
    expect(document.querySelector(".live")).not.toBeNull();
    expect(document.body.textContent).toContain("Sun 29 Nov is being played right now");
  });

  it("admits when it is showing a cached read rather than a live one", () => {
    const m = buildModel({ ...loaded(db([set(25, 20)])), source: "raw" });
    document.body.innerHTML = ladderViewHtml(m);
    expect(document.body.textContent).toContain("up to five minutes old");
  });
});

describe("the profile", () => {
  const m = model(db([set(25, 10), set(20, 25), set(25, 22)]));
  const row = m.rows.find((r) => r.id === "a1")!;

  it("shows the name, exact rating and band", () => {
    document.body.innerHTML = profileHtml(row);
    expect(document.body.textContent).toContain("Player A1");
    expect(document.body.textContent).toContain(String(row.standing.rating));
    expect(document.querySelector(".stars")).not.toBeNull();
  });

  it("lists sessions with their sets as win/loss pills", () => {
    document.body.innerHTML = profileHtml(row);
    expect(document.querySelectorAll(".pill")).toHaveLength(3);
    expect(document.querySelectorAll(".pill.w")).toHaveLength(2);
    expect(document.querySelectorAll(".pill.l")).toHaveLength(1);
  });

  it("draws one chart point per set", () => {
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-chart]") as HTMLElement;
    mountChart(host, row);
    // Premise 5: a point per set, not per session.
    expect(host.querySelectorAll("circle.dot")).toHaveLength(3);
    expect(host.querySelectorAll("rect.hit")).toHaveLength(3);
  });

  it("draws the star bands as zones behind the curve", () => {
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-chart]") as HTMLElement;
    mountChart(host, row);
    expect(host.querySelectorAll("rect[fill^='var(--zone-']").length).toBeGreaterThan(0);
    expect(host.querySelector("path.curve")).not.toBeNull();
  });

  it("says so plainly when a player has never played", () => {
    const fresh = model(db([]));
    const host = document.createElement("div");
    mountChart(host, fresh.rows[0]!);
    expect(host.textContent).toContain("starts at the first set played");
  });
});

describe("the credential boundary", () => {
  // #33 and #10: the dashboard bundle must contain no token-handling code.
  // A static check, because this is a property of the module graph rather than
  // of any runtime behaviour — and it is the kind of thing a convenient import
  // would quietly undo.
  //
  // Comments are stripped first: prose about the boundary should not be able
  // to fail the check on the boundary, which is exactly what happened the
  // first time this ran.
  const code = (source: string): string =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*)/.test(line))
      .join("\n");

  // Every module the dashboard pulls in, transitively — including the shared
  // config. Checking only the files written for the dashboard was not enough:
  // the first version of this suite passed while the built dashboard chunk
  // still preloaded the string `teambalance.token`, because config.ts exported
  // it alongside DATA_REPO.
  const sources: Array<[string, string]> = [
    ["src/dashboard.ts", entrySrc],
    ["src/ui/dashboard.ts", viewSrc],
    ["src/ui/chart.ts", chartSrc],
    ["src/storage/publicRead.ts", readSrc],
    ["src/config.ts", configSrc],
  ];

  it("never imports the write path", () => {
    for (const [name, source] of sources) {
      expect(code(source), name).not.toMatch(/from "[./]*storage\/(github|store)\.js"/);
    }
  });

  it("never touches localStorage", () => {
    for (const [name, source] of sources) {
      expect(code(source), name).not.toContain("localStorage");
    }
  });

  it("never names the token storage key", () => {
    for (const [name, source] of sources) {
      expect(code(source), name).not.toContain("TOKEN_STORAGE_KEY");
    }
  });
});

describe("the page itself", () => {
  it("is noindex, so nobody arrives by googling a team-mate", () => {
    // Premise 4: unlisted, not private.
    expect(pageHtml).toMatch(/<meta name="robots" content="[^"]*noindex/);
  });

  it("loads its own entry, not the organizer app's", () => {
    expect(pageHtml).toContain("/src/dashboard.ts");
    expect(pageHtml).not.toContain("/src/main.ts");
  });
});
