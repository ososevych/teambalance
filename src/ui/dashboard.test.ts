/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import {
  aboutViewHtml,
  buildModel,
  ladderViewHtml,
  mountBadgeHelp,
  mountMateMap,
  mountShare,
  mountWeekChart,
  mountChart,
  profileHtml,
  sessionsViewHtml,
  sessionViewHtml,
  shareUrlFor,
  wireOpeners,
  type OpenTarget,
} from "./dashboard.js";
import {
  DEMOLITION_MARGIN,
  OUTGREW_SEED_MARGIN,
  REGULAR_SESSIONS,
  STREAK_TIERS,
  WELL_TRAVELLED_MATES,
  SET_MILESTONES,
  SESSION_MILESTONES,
} from "../core/badges.js";
// `?raw` is declared by vite/client, so the bundle's own sources can be
// inspected without pulling in Node types.
import entrySrc from "../dashboard.ts?raw";
import viewSrc from "./dashboard.ts?raw";
import chartSrc from "./chart.ts?raw";
import mateMapSrc from "./mateMap.ts?raw";
import weekChartSrc from "./weekChart.ts?raw";
import matesSrc from "../core/mates.ts?raw";
import weeksSrc from "../core/weeks.ts?raw";
import readSrc from "../storage/publicRead.ts?raw";
import trackSrc from "../analytics/track.ts?raw";
import analyticsPageSrc from "../analytics/page.ts?raw";
// config.ts is shared with the organizer app, so whatever it exports lands in
// the chunk both pages load. It belongs in the boundary check for that reason.
import configSrc from "../config.ts?raw";
import pageHtml from "../../dashboard.html?raw";
import dashboardCss from "../dashboard.css?raw";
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

describe("players who have not played yet", () => {
  /** Two newcomers on the list, never on court — one seeded at the top. */
  const withNewcomers = (): Db => {
    const d = db([set(25, 20), set(25, 12)]);
    d.players.push(
      { id: "n1", name: "Zed Newcomer", active: true, seedRating: 1650 },
      { id: "n2", name: "Amy Newcomer", active: true, seedRating: 1350 },
    );
    return d;
  };

  it("keeps them off the ranked table, so a high seed cannot outrank people who played", () => {
    document.body.innerHTML = ladderViewHtml(model(withNewcomers()));
    const ranked = [...document.querySelectorAll("table.ladder tr.row")].map(
      (row) => (row as HTMLElement).dataset.player,
    );
    expect(ranked).toHaveLength(12);
    expect(ranked).not.toContain("n1");
    expect(ranked).not.toContain("n2");
  });

  it("names them in a separate list, alphabetically, with no rating or place", () => {
    document.body.innerHTML = ladderViewHtml(model(withNewcomers()));
    const waiting = document.querySelector("[data-waiting]");
    expect(waiting?.querySelector("summary")?.textContent).toBe("Not played yet · 2");
    const names = [...waiting!.querySelectorAll(".waiting-player")].map((b) => (b as HTMLElement).dataset.player);
    expect(names).toEqual(["n2", "n1"]);
    expect(waiting!.textContent).not.toContain("1650");
    expect(waiting!.textContent).not.toContain("1350");
  });

  it("still opens their profile from the list", () => {
    document.body.innerHTML = ladderViewHtml(model(withNewcomers()));
    expect(document.querySelector('.waiting-player[data-player="n1"]')).not.toBeNull();
  });

  it("counts both groups under the heading", () => {
    document.body.innerHTML = ladderViewHtml(model(withNewcomers()));
    expect(document.querySelector("[data-pool-count]")?.textContent).toBe(
      "12 rated · 2 waiting for their first set",
    );
  });

  it("shows no waiting list, and no waiting count, when everyone has played", () => {
    document.body.innerHTML = ladderViewHtml(model(db([set(25, 20)])));
    expect(document.querySelector("[data-waiting]")).toBeNull();
    expect(document.querySelector("[data-pool-count]")?.textContent).toBe("12 rated");
  });

  it("says so plainly when nobody has played a set yet", () => {
    document.body.innerHTML = ladderViewHtml(model(db([])));
    expect(document.querySelector("table.ladder")).toBeNull();
    expect(document.body.textContent).toContain("Nobody has played a set yet");
    expect(document.querySelector("[data-waiting] summary")?.textContent).toBe("Not played yet · 12");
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

  it("shows the starting level, and how far the player has moved from it", () => {
    document.body.innerHTML = profileHtml(row);
    const stats = (document.querySelector(".phead-stats")?.textContent ?? "").replace(/\s+/g, " ");
    expect(stats).toContain(`Starting level ${String(row.seed)}`);
    // The seed is an input, so the difference is the only part that was earned.
    expect(stats).toMatch(/[+-]\d+ since/);
    expect(stats).toContain("3 sets across 1 session");
  });

  it("says plainly that nothing has moved for a player with no sets", () => {
    const fresh = model(db([]));
    document.body.innerHTML = profileHtml(fresh.rows[0]!);
    const stats = (document.querySelector(".phead-stats")?.textContent ?? "").replace(/\s+/g, " ");
    expect(stats).toContain("no sets played yet");
    expect(stats).not.toMatch(/[+-]\d+ since/);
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

  it("gives every rect in the chart an explicit fill", () => {
    // The bug this exists for: the hover targets carried no `fill`, so they
    // painted BLACK over the whole plot — five opaque bars with four gaps.
    // The old test counted the rects and passed, because counting an element
    // says nothing about whether it is visible and jsdom does not paint.
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-chart]") as HTMLElement;
    Object.defineProperty(host, "clientWidth", { value: 338, configurable: true });
    mountChart(host, row);

    const rects = [...host.querySelectorAll("svg rect")];
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects) {
      // No rect may rely on the SVG default fill, which is black.
      expect(rect.getAttribute("fill"), rect.getAttribute("class") ?? "(no class)").toBeTruthy();
    }
    for (const hit of host.querySelectorAll("svg rect.hit")) {
      expect(hit.getAttribute("fill")).toBe("transparent");
    }
  });

  it("tiles the hover targets edge to edge, with no dead zones", () => {
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-chart]") as HTMLElement;
    Object.defineProperty(host, "clientWidth", { value: 338, configurable: true });
    mountChart(host, row);

    const hits = [...host.querySelectorAll("svg rect.hit")].map((r) => ({
      left: Number(r.getAttribute("x")),
      width: Number(r.getAttribute("width")),
    }));
    expect(hits.length).toBe(row.curve.length);
    for (let i = 1; i < hits.length; i += 1) {
      const previousRight = hits[i - 1]!.left + hits[i - 1]!.width;
      expect(Math.abs(previousRight - hits[i]!.left)).toBeLessThan(0.2);
    }
  });

  it("says so plainly when a player has never played", () => {
    const fresh = model(db([]));
    const host = document.createElement("div");
    mountChart(host, fresh.rows[0]!);
    expect(host.textContent).toContain("starts at the first set played");
  });
});

describe("badge help", () => {
  // Several wins in a row so the profile actually carries badges to click.
  const m = model(db([set(25, 10), set(25, 12), set(25, 14)]));
  const row = m.rows.find((r) => r.id === "a1")!;

  const mounted = (): HTMLElement => {
    document.body.innerHTML = profileHtml(row);
    mountBadgeHelp(document.body);
    return document.body;
  };

  it("renders every badge as a real button, so touch and keyboard both work", () => {
    const scope = mounted();
    const chips = [...scope.querySelectorAll(".badge[data-badge]")];
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.getAttribute("aria-expanded")).toBe("false");
    }
  });

  it("starts with nothing explained", () => {
    const slot = mounted().querySelector("[data-badge-how]") as HTMLElement;
    expect(slot.hidden).toBe(true);
    expect(slot.textContent).toBe("");
  });

  it("explains on hover, for a mouse", () => {
    const scope = mounted();
    const chip = scope.querySelector('.badge[data-badge="clean-sweep"]') as HTMLElement;
    chip.dispatchEvent(new MouseEvent("mouseenter"));
    const slot = scope.querySelector("[data-badge-how]") as HTMLElement;
    expect(slot.hidden).toBe(false);
    expect(slot.textContent).toContain("Win every set of a session");
  });

  it("forgets again when the mouse leaves, if nothing was pinned", () => {
    const scope = mounted();
    const chip = scope.querySelector('.badge[data-badge="clean-sweep"]') as HTMLElement;
    chip.dispatchEvent(new MouseEvent("mouseenter"));
    chip.dispatchEvent(new MouseEvent("mouseleave"));
    expect((scope.querySelector("[data-badge-how]") as HTMLElement).hidden).toBe(true);
  });

  it("pins on tap, so the text survives a finger leaving the screen", () => {
    const scope = mounted();
    const chip = scope.querySelector('.badge[data-badge="clean-sweep"]') as HTMLElement;
    chip.click();
    chip.dispatchEvent(new MouseEvent("mouseleave"));
    const slot = scope.querySelector("[data-badge-how]") as HTMLElement;
    expect(slot.hidden).toBe(false);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes when the pinned badge is tapped again", () => {
    const scope = mounted();
    const chip = scope.querySelector('.badge[data-badge="clean-sweep"]') as HTMLElement;
    chip.click();
    chip.click();
    expect((scope.querySelector("[data-badge-how]") as HTMLElement).hidden).toBe(true);
    expect(chip.getAttribute("aria-expanded")).toBe("false");
  });

  it("also opens on keyboard focus", () => {
    const scope = mounted();
    const chip = scope.querySelector('.badge[data-badge="clean-sweep"]') as HTMLElement;
    chip.dispatchEvent(new FocusEvent("focus"));
    expect((scope.querySelector("[data-badge-how]") as HTMLElement).hidden).toBe(false);
  });

  it("points an unbadged player at the full list rather than leaving them guessing", () => {
    const fresh = model(db([]));
    document.body.innerHTML = profileHtml(fresh.rows[0]!);
    expect(document.querySelector('[data-view="about"]')).not.toBeNull();
  });
});

describe("the badge legend", () => {
  const m = model(db([set(25, 10)]));

  it("lists every badge kind, including ones nobody has", () => {
    document.body.innerHTML = aboutViewHtml(m);
    expect(document.querySelectorAll(".legend dt")).toHaveLength(10);
    const text = document.body.textContent ?? "";
    for (const name of ["Clean sweep", "Held the line", "Demolition", "Longest streak",
      "Outgrew your seeding", "Well travelled", "Regular", "Sets played", "Sessions", "Day one"]) {
      expect(text).toContain(name);
    }
  });

  it("takes its numbers from the rule's own constants, so the copy cannot drift", () => {
    // The usual way help text starts lying is a retyped threshold.
    document.body.innerHTML = aboutViewHtml(m);
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(`${String(DEMOLITION_MARGIN)} points or more`);
    expect(text).toContain(`${String(OUTGREW_SEED_MARGIN)} points above`);
    expect(text).toContain(`${String(WELL_TRAVELLED_MATES)} different team-mates`);
    expect(text).toContain(`${String(REGULAR_SESSIONS)} sessions in a row`);
    expect(text).toContain(`Win ${String(STREAK_TIERS[0])} sets in a row`);
  });
});

describe("sessions", () => {
  const m = model(db([set(25, 10), set(20, 25), set(25, 22)]));

  it("lists every session with its scores", () => {
    document.body.innerHTML = sessionsViewHtml(m);
    expect(document.querySelectorAll(".session-card")).toHaveLength(1);
    expect(document.body.textContent).toContain("25–10");
    expect(document.body.textContent).toContain("20–25");
  });

  it("marks a session still being played", () => {
    document.body.innerHTML = sessionsViewHtml(model(db([set(25, 10)], false)));
    expect(document.querySelector(".live-badge")).not.toBeNull();
  });

  it("shows newest first, so last Sunday is at the top", () => {
    const two = db([set(25, 10)]);
    two.sessions = [
      { ...two.sessions[0]!, id: "2026-11-22", label: "Sun 22 Nov" },
      { ...two.sessions[0]!, id: "2026-11-29", label: "Sun 29 Nov" },
    ];
    expect(model(two).sessions.map((s) => s.label)).toEqual(["Sun 29 Nov", "Sun 22 Nov"]);
  });

  it("shows each set with both rosters and what it did to each rating", () => {
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    expect(document.querySelectorAll(".set")).toHaveLength(3);
    // Twelve players credited per set, each with a signed move.
    expect(document.querySelectorAll(".set")[0]!.querySelectorAll(".side-player")).toHaveLength(12);
    expect(document.querySelectorAll(".set")[0]!.querySelectorAll(".delta").length).toBe(12);
  });

  it("names which team won each set", () => {
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    const results = [...document.querySelectorAll(".set-result")].map((r) =>
      (r.textContent ?? "").replace(/\s+/g, " ").trim(),
    );
    // Scores were 25-10, 20-25, 25-22: Gold, Navy, Gold.
    expect(results[0]).toContain("Gold won");
    expect(results[1]).toContain("Navy won");
    expect(results[2]).toContain("Gold won");
    expect(document.body.textContent).toContain("Gold");
    expect(document.body.textContent).toContain("Navy");
  });

  it("shows each side's win probability from before the set, summing to 100%", () => {
    for (const set of m.sessions[0]!.sets) {
      expect(set.expected[0] + set.expected[1]).toBeCloseTo(1, 10);
    }
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    const odds = [...document.querySelectorAll(".odds")].map((o) => o.textContent?.trim());
    expect(odds).toHaveLength(6); // two sides across three sets
    for (const value of odds) expect(value).toMatch(/^\d{1,3}%$/);
  });

  it("computes the probability from the ratings before the set, not after", () => {
    // Equal seeds, so the first set is a dead heat; by the third the winners
    // of the first two are favoured. A model reading the final ratings would
    // show the same number for every set.
    const even = model(db([set(25, 10), set(25, 10), set(25, 10)]));
    const probabilities = even.sessions[0]!.sets.map((s) => s.expected[0]);
    expect(probabilities[0]).toBeCloseTo(0.5, 6);
    expect(probabilities[1]).toBeGreaterThan(probabilities[0]!);
    expect(probabilities[2]).toBeGreaterThan(probabilities[1]!);
  });

  it("calls the winner the outsider only when they really were", () => {
    const even = model(db([set(25, 10), set(10, 25)]));
    document.body.innerHTML = sessionViewHtml(even.sessions[0]!);
    const results = [...document.querySelectorAll(".set-result")].map((r) => r.textContent ?? "");
    // Set 1 is a coin flip, so nothing is claimed. Set 2's winners had already
    // lost once and were behind, so they were genuinely the outsider.
    expect(results[0]).not.toContain("outsider");
    expect(results[1]).toContain("outsider");
  });

  it("emphasises the winning score in the list, so it reads at a glance", () => {
    document.body.innerHTML = sessionsViewHtml(m);
    const bolded = [...document.querySelectorAll(".score b")].map((b) => b.textContent);
    expect(bolded).toEqual(["25", "25", "25"]);
  });

  it("warns that Gold and Navy are court sides, not fixed teams, once rebalanced", () => {
    const rebalanced = db([set(25, 10), set(25, 12)]);
    rebalanced.sessions[0]!.sets[1]!.lineupSeq = 2;
    rebalanced.sessions[0]!.lineups.push({ seq: 2, sideA: SIX_A, sideB: SIX_B });
    document.body.innerHTML = sessionViewHtml(model(rebalanced).sessions[0]!);
    expect(document.body.textContent).toContain("not fixed teams");
    // A single-lineup session has nothing to warn about.
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    expect(document.body.textContent).not.toContain("not fixed teams");
  });

  it("marks the winning side, and only one of them", () => {
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    const first = document.querySelectorAll(".set")[0]!;
    expect(first.querySelectorAll(".side.won")).toHaveLength(1);
  });

  it("says when a side was a player down, because the score alone hides it", () => {
    const short = db([
      {
        lineupSeq: 1,
        sideA: { players: SIX_A.slice(0, 5), points: 25 },
        sideB: { players: SIX_B, points: 20 },
      },
    ]);
    document.body.innerHTML = sessionViewHtml(model(short).sessions[0]!);
    expect(document.body.textContent).toContain("a player down");
    expect(document.querySelectorAll(".short")).toHaveLength(1);
  });

  it("marks where the teams were rebalanced", () => {
    const rebalanced = db([set(25, 10), set(25, 12)]);
    rebalanced.sessions[0]!.sets[1]!.lineupSeq = 2;
    rebalanced.sessions[0]!.lineups.push({ seq: 2, sideA: SIX_A, sideB: SIX_B });
    document.body.innerHTML = sessionViewHtml(model(rebalanced).sessions[0]!);
    expect(document.body.textContent).toContain("Teams rebalanced");
  });

  it("is reachable from a profile's history rows", () => {
    const row = m.rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(row);
    const link = document.querySelector(".history tr.row");
    expect(link?.getAttribute("data-session")).toBe("2026-11-29");
  });
});

describe("the explainer", () => {
  const m = model(db([set(25, 10), set(20, 25), set(25, 22)]));

  it("makes the argument that justifies the method, not just the formula", () => {
    document.body.innerHTML = aboutViewHtml(m);
    const text = document.body.textContent ?? "";
    expect(text).toContain("collinearity");
    expect(text).toContain("TrueSkill");
    expect(text).toContain("Plus-Minus");
    // The point the whole page exists to make.
    expect(text).toContain("what makes the rating possible");
  });

  it("is honest about the limits rather than only the mechanism", () => {
    document.body.innerHTML = aboutViewHtml(m);
    const text = document.body.textContent ?? "";
    expect(text).toContain("not a verdict on you");
    expect(text).toContain("does not measure uncertainty");
    expect(text).toContain("cannot see roles");
  });

  it("counts the real sets rather than claiming more evidence than exists", () => {
    document.body.innerHTML = aboutViewHtml(m);
    const flat = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(flat).toContain("There are 3 sets in the record");
  });
});

describe("navigation", () => {
  const m = model(db([set(25, 10)]));

  it("offers the pool, the sessions and the explainer from every view", () => {
    for (const html of [ladderViewHtml(m), sessionsViewHtml(m), aboutViewHtml(m)]) {
      document.body.innerHTML = html;
      expect([...document.querySelectorAll(".nav-item")].map((n) => n.getAttribute("data-view"))).toEqual([
        "pool",
        "sessions",
        "about",
      ]);
    }
  });

  it("marks the current view for screen readers, not just visually", () => {
    document.body.innerHTML = sessionsViewHtml(m);
    expect(document.querySelector('[aria-current="page"]')?.getAttribute("data-view")).toBe("sessions");
  });

  it("points an organizer at the app that can host a session", () => {
    document.body.innerHTML = ladderViewHtml(m);
    const link = document.querySelector(".foot.host a");
    expect(link?.getAttribute("href")).toBe("./");
    expect(document.body.textContent).toContain("Hosting a session?");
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
    ["src/ui/mateMap.ts", mateMapSrc],
    ["src/ui/weekChart.ts", weekChartSrc],
    ["src/core/mates.ts", matesSrc],
    ["src/core/weeks.ts", weeksSrc],
    ["src/storage/publicRead.ts", readSrc],
    ["src/config.ts", configSrc],
    // The visit counter ships in this bundle too, and it is exactly the kind of
    // module that wants to remember a choice in browser storage. It is held to
    // the same rule, which is why the opt-out is the browser's Do Not Track
    // signal rather than a stored switch.
    ["src/analytics/track.ts", trackSrc],
    ["src/analytics/page.ts", analyticsPageSrc],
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

  it("turns off the counter's automatic page view", () => {
    // This page renders five views from one document. The automatic count sees
    // only the first, so it would report that nobody ever opens a profile.
    // Every view is sent from src/analytics/track.ts instead.
    expect(pageHtml).toContain("data-goatcounter");
    expect(pageHtml).toMatch(/data-goatcounter-settings='[^']*"no_onload":\s*true/);
  });
});

describe("the masthead band", () => {
  const m = () => model(db([set(25, 20), set(20, 25)]));

  it("is across the top of all three tabs", () => {
    const model_ = m();
    for (const [name, html] of [
      ["pool", ladderViewHtml(model_)],
      ["sessions", sessionsViewHtml(model_)],
      ["about", aboutViewHtml(model_)],
    ] as const) {
      document.body.innerHTML = html;
      const hero = document.querySelector(".hero");
      expect(hero, name).not.toBeNull();
      expect(hero?.querySelector(".hero-line")?.textContent).toBe("Even sides, every Sunday.");
      expect(hero?.querySelector(".eyebrow")?.textContent).toContain("Kraków");
    }
  });

  it("is not on a profile or a session, which are not tabs", () => {
    // Those are reached by tapping something and open with a back button. A
    // photograph above content somebody navigated to on purpose is a wall.
    const model_ = m();
    for (const [name, html] of [
      ["session", sessionViewHtml(model_.sessions[0]!)],
      ["profile", profileHtml(model_.rows[0]!)],
    ] as const) {
      document.body.innerHTML = html;
      expect(document.querySelector(".hero"), name).toBeNull();
    }
  });

  it("replaces the plain masthead rather than stacking on top of it", () => {
    for (const html of [ladderViewHtml(m()), sessionsViewHtml(m()), aboutViewHtml(m())]) {
      document.body.innerHTML = html;
      expect(document.querySelectorAll(".masthead")).toHaveLength(0);
      // ...and the eyebrow is said once, not twice.
      expect(document.querySelectorAll(".eyebrow")).toHaveLength(1);
    }
  });

  it("holds the scrollbar's space, so it does not step sideways between tabs", () => {
    // Sessions is short enough not to scroll while the pool and the explainer
    // are not, so moving to it used to remove the scrollbar, widen the
    // viewport and re-centre the column — the band visibly jumping on every
    // other tap. Layout cannot be measured in jsdom, so this guards the
    // declaration that fixes it.
    expect(dashboardCss).toMatch(/html\s*\{[^}]*scrollbar-gutter:\s*stable/);
  });

  it("is the same width on every tab", () => {
    // The explainer caps its measure at 62 characters for reading. If that cap
    // wrapped the whole view, the band would be narrower on that tab and would
    // visibly jump as you moved between them.
    document.body.innerHTML = aboutViewHtml(m());
    const prose = document.querySelector(".prose");
    expect(prose).not.toBeNull();
    expect(prose?.querySelector(".hero"), "the band must sit outside the measure").toBeNull();
    expect(document.querySelector(".hero")).not.toBeNull();
    // The article itself is still inside it.
    expect(prose?.textContent).toContain("Why this is normally hard");
  });

  it("carries no caption, because the picture is not an argument", () => {
    document.body.innerHTML = ladderViewHtml(m());
    const text = (document.querySelector(".hero")?.textContent ?? "").replace(/\s+/g, " ");
    expect(text).not.toContain("Teams redrawn");
    expect(text).not.toContain("played every set");
    expect(text).not.toContain("organiser");
  });

  it("names who is in the picture, in the alt text", () => {
    // The band shows no caption, so this is the only place the photograph is
    // described — and it has to describe what is actually there.
    document.body.innerHTML = ladderViewHtml(m());
    const alt = document.querySelector<HTMLImageElement>(".hero-img")?.alt ?? "";
    expect(alt).toContain("Maria Sz.");
    expect(alt).toContain("centre");
    expect(alt.length).toBeGreaterThan(30);
  });

  it("offers both widths, with a sizes hint matching the column", () => {
    document.body.innerHTML = ladderViewHtml(m());
    const img = document.querySelector<HTMLImageElement>(".hero-img");
    expect(img?.getAttribute("srcset")).toMatch(/800w/);
    expect(img?.getAttribute("srcset")).toMatch(/1600w/);
    // The content column is 760px, so a 100vw hint above it would pull the
    // large candidate on every desktop.
    expect(img?.getAttribute("sizes")).toContain("760px");
  });

  it("reserves its own height, so the ladder does not jump when the photo lands", () => {
    document.body.innerHTML = ladderViewHtml(m());
    const img = document.querySelector<HTMLImageElement>(".hero-img");
    expect(img?.getAttribute("width")).toBe("1600");
    expect(img?.getAttribute("height")).toBe("500");
    expect(img?.getAttribute("fetchpriority")).toBe("high");
  });
});

describe("telling the players what the page is", () => {
  const about = () => {
    document.body.innerHTML = aboutViewHtml(model(db([set(25, 10)])));
    return (document.body.textContent ?? "").replace(/\s+/g, " ");
  };

  it("says the page is unlisted rather than private", () => {
    // ADR 0003: the players are told in those terms, not left to assume a
    // privacy the page does not have.
    expect(about()).toContain("unlisted, not private");
  });

  it("says that visits are counted, and that profile views are among them", () => {
    const text = about();
    expect(text).toContain("counts visits");
    expect(text).toContain("whose profile");
  });

  it("says what the counting cannot see, because that is the part that worries people", () => {
    const text = about();
    expect(text).toContain("never who did the opening");
    expect(text).toContain("no cookie");
  });

  it("tells a player how to opt out, using a setting they already have", () => {
    const text = about();
    expect(text).toContain("Do Not Track");
    expect(text).toContain("Global Privacy Control");
  });

  it("offers a switch, so opting out does not need a browser setting", () => {
    document.body.innerHTML = aboutViewHtml(model(db([set(25, 10)])));
    const button = document.querySelector("[data-toggle-counting]");
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("turn counting off");
    // The remembering is the counter's script, never ours — this bundle is
    // tested never to touch browser storage, and the button only sets a
    // fragment and reloads.
    expect(entrySrc).toContain("toggle-goatcounter");
    expect(entrySrc).not.toContain("localStorage");
  });
});

describe("milestones on the profile", () => {
  it("tells a player with no badges what is in reach just by turning up", () => {
    // b-side lost all three sets: no win badges, but the next milestone shows.
    const m = model(db([set(25, 10), set(25, 12), set(25, 14)]));
    const row = m.rows.find((r) => r.id === "b1")!;
    document.body.innerHTML = profileHtml(row);
    const line = (document.querySelector("[data-next-up]")?.textContent ?? "").replace(/\s+/g, " ");
    expect(line).toContain(`${String(SET_MILESTONES[0])} sets — ${String(SET_MILESTONES[0] - 3)} to go`);
    expect(line).toContain(`${String(SESSION_MILESTONES[0])} sessions — ${String(SESSION_MILESTONES[0] - 1)} to go`);
  });

  it("explains the milestones from their own constants", () => {
    document.body.innerHTML = aboutViewHtml(model(db([set(25, 10)])));
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(`Play ${String(SET_MILESTONES[0])} sets, then ${String(SET_MILESTONES[1])} and ${String(SET_MILESTONES[2])}`);
    expect(text).toContain(`Turn up for ${String(SESSION_MILESTONES[0])} sessions in total`);
  });
});

describe("who you play with, on the profile", () => {
  it("ranks the subject's mates strongest first, with their names resolved", () => {
    const m = model(db([set(25, 20), set(25, 12)]));
    const row = m.rows.find((r) => r.id === "a1")!;
    // a1's side never changed, so all five team-mates sit at two sets from two.
    expect(row.mates).toHaveLength(5);
    expect(row.mates.every((t) => t.together === 2 && t.share === 1)).toBe(true);
    expect(row.mates.map((t) => t.name)).not.toContain("Player A1");
    expect(row.mates[0]!.name).toMatch(/^Player A/);
  });

  it("never lists an opponent as a mate", () => {
    const m = model(db([set(25, 20)]));
    const row = m.rows.find((r) => r.id === "a1")!;
    expect(row.mates.map((t) => t.id).filter((id) => id.startsWith("b"))).toEqual([]);
  });

  it("names the closest mate, sets, and win-rate in the caption", () => {
    const m = model(db([set(25, 20), set(25, 12)]));
    const row = m.rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(row);
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Who you play with");
    expect(text).toMatch(/Closer orbits mean you share a side more often — Player A\d, 2 of your 2 sets \(100% win\)/);
  });

  it("draws the map and chemistry HUD into its host", () => {
    const m = model(db([set(25, 20), set(25, 12)]));
    const row = m.rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-mate-map]") as HTMLElement;
    mountMateMap(host, row);
    expect(host.querySelectorAll(".mate-node")).toHaveLength(5);
    expect(host.querySelector(".mate-ego-name")?.textContent).toBe("Player A1");
    expect(host.querySelectorAll(".mate-detail.on")).toHaveLength(0);
    const hudText = document.querySelector("[data-mate-hud]")?.textContent ?? "";
    expect(hudText).toContain("Most frequent:");
    expect(hudText).toContain("Best win-rate:");
  });

  it("says there is nobody yet when no sets have been played", () => {
    const row = model(db([])).rows[0]!;
    expect(row.mates).toEqual([]);
    document.body.innerHTML = profileHtml(row);
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Nobody yet");
  });
});

describe("week by week, on the profile", () => {
  it("gives the player one week for the one session played", () => {
    const row = model(db([set(25, 20), set(25, 12)])).rows.find((r) => r.id === "a1")!;
    expect(row.weeks).toHaveLength(1);
    expect(row.weeks[0]).toMatchObject({ weekStart: "2026-11-23", sets: 2, won: 2 });
  });

  it("counts the losing side's sets too, with no wins", () => {
    const row = model(db([set(25, 20), set(25, 12)])).rows.find((r) => r.id === "b1")!;
    expect(row.weeks[0]).toMatchObject({ sets: 2, won: 0 });
  });

  it("spells attendance out in the caption rather than leaving it to be counted", () => {
    const row = model(db([set(25, 20)])).rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(row);
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Week by week");
    expect(text).toContain("Turned up 1 of the last 1 week.");
  });

  it("draws a block per set into its host", () => {
    const row = model(db([set(25, 20), set(25, 12), set(18, 25)])).rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-week-chart]") as HTMLElement;
    mountWeekChart(host, row);
    expect(host.querySelectorAll(".week-set")).toHaveLength(3);
    expect(host.querySelectorAll(".week-set.won")).toHaveLength(2);
    expect(host.querySelectorAll(".week-set.lost")).toHaveLength(1);
  });

  it("waits for the first set before starting the run", () => {
    const row = model(db([])).rows[0]!;
    expect(row.weeks).toEqual([]);
    document.body.innerHTML = profileHtml(row);
    expect((document.body.textContent ?? "")).toContain("first week starts at the first set played");
  });
});

describe("opening things from the profile's charts", () => {
  const m = model(db([set(25, 20), set(25, 12), set(18, 25)]));
  const row = m.rows.find((r) => r.id === "a1")!;

  it("makes every mate on the map a link to their profile", () => {
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-mate-map]") as HTMLElement;
    mountMateMap(host, row);
    const ids = [...host.querySelectorAll(".mate-node")].map((n) => (n as SVGElement).dataset.player);
    // a1's five team-mates, and nobody from the other side.
    expect(ids).toEqual(["a2", "a3", "a4", "a5", "a6"]);
  });

  it("does not offer a deactivated mate, who has no row to open", () => {
    const d = db([set(25, 20)]);
    d.players[1]!.active = false; // a2
    const deactivated = model(d).rows.find((r) => r.id === "a1")!;
    document.body.innerHTML = profileHtml(deactivated);
    const host = document.querySelector("[data-mate-map]") as HTMLElement;
    mountMateMap(host, deactivated);
    const nodes = [...host.querySelectorAll(".mate-node")] as SVGElement[];
    const a2 = nodes.find((n) => (n.querySelector(".mate-name")?.textContent ?? "") === "Player A2");
    expect(a2, "a2 is still drawn, because the sets still replay").toBeDefined();
    expect(a2!.dataset.player).toBeUndefined();
    expect(nodes.filter((n) => n.dataset.player !== undefined)).toHaveLength(4);
  });

  it("links each played week to its session", () => {
    document.body.innerHTML = profileHtml(row);
    const host = document.querySelector("[data-week-chart]") as HTMLElement;
    mountWeekChart(host, row);
    const hits = [...host.querySelectorAll(".week-hit")] as SVGElement[];
    expect(hits).toHaveLength(1);
    expect(hits[0]!.dataset.session).toBe("2026-11-29");
    // And the session it names really is in the model, so the link resolves.
    expect(m.sessions.map((s) => s.id)).toContain(hits[0]!.dataset.session);
  });

  it("reaches both charts with the page's own opener, which is wired after mounting", () => {
    // The charts are SVG built after profileHtml, so this is the part that
    // silently breaks if the opener runs too early or skips non-HTML elements.
    document.body.innerHTML = profileHtml(row);
    const scope = document.body;
    mountMateMap(scope.querySelector("[data-mate-map]") as HTMLElement, row);
    mountWeekChart(scope.querySelector("[data-week-chart]") as HTMLElement, row);
    const openable = scope.querySelectorAll("[data-player], [data-session]");
    expect(openable.length).toBeGreaterThanOrEqual(6);
    for (const element of openable) {
      expect(element.getAttribute("tabindex"), element.tagName).toBe("0");
      expect(element.getAttribute("role")).toBe("button");
    }
  });
});

describe("the opener, driven rather than inspected", () => {
  const m = model(db([set(25, 20), set(25, 12), set(18, 25)]));
  const row = m.rows.find((r) => r.id === "a1")!;

  /** Mount a profile exactly as the page does: HTML, charts, then openers. */
  const openProfile = () => {
    const opened: Array<Record<string, string | undefined>> = [];
    document.body.innerHTML = profileHtml(row);
    mountMateMap(document.querySelector("[data-mate-map]") as HTMLElement, row);
    mountWeekChart(document.querySelector("[data-week-chart]") as HTMLElement, row);
    wireOpeners(document.body, (target) => opened.push({ ...target } as Record<string, string | undefined>));
    return opened;
  };

  const mouseClick = (element: Element): void => {
    element.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  };
  const tap = (element: Element): void => {
    element.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  };

  it("opens a mate's profile on a mouse click", () => {
    const opened = openProfile();
    const node = document.querySelectorAll(".mate-node")[0] as SVGElement;
    mouseClick(node);
    expect(opened).toEqual([{ playerId: node.dataset.player }]);
  });

  it("opens the session behind a week on a mouse click", () => {
    const opened = openProfile();
    mouseClick(document.querySelector(".week-hit") as SVGElement);
    expect(opened).toEqual([{ sessionId: "2026-11-29" }]);
  });

  it("opens a mate from the keyboard", () => {
    const opened = openProfile();
    const node = document.querySelectorAll(".mate-node")[1] as SVGElement;
    node.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(opened).toEqual([{ playerId: node.dataset.player }]);
  });

  it("opens a week from the keyboard", () => {
    const opened = openProfile();
    const hit = document.querySelector(".week-hit") as SVGElement;
    hit.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(opened).toEqual([{ sessionId: "2026-11-29" }]);
  });

  it("shows the figures on the first tap and opens on the second", () => {
    // Touch has no hover, so the first tap stands in for one.
    const opened = openProfile();
    const node = document.querySelectorAll(".mate-node")[0] as SVGElement;
    tap(node);
    expect(opened, "the first tap must not navigate").toEqual([]);
    expect(document.querySelectorAll(".mate-detail.on")).toHaveLength(1);
    tap(node);
    expect(opened).toEqual([{ playerId: node.dataset.player }]);
  });

  it("disarms when the next tap lands on a different mate", () => {
    const opened = openProfile();
    const nodes = document.querySelectorAll(".mate-node");
    tap(nodes[0] as SVGElement);
    tap(nodes[1] as SVGElement);
    expect(opened, "tapping a different mate reveals it rather than opening it").toEqual([]);
    expect((document.querySelector(".mate-detail.on") as SVGElement).dataset.detail).toBe("1");
  });

  it("disarms when a tap lands on empty space, so a stray tap never navigates", () => {
    const opened = openProfile();
    const node = document.querySelectorAll(".mate-node")[0] as SVGElement;
    tap(node);
    tap(document.querySelector(".mate-map") as SVGElement);
    expect(document.querySelectorAll(".mate-detail.on")).toHaveLength(0);
    tap(node);
    expect(opened, "arming was cleared, so this tap only reveals").toEqual([]);
  });

  it("does not navigate from a mate with no profile", () => {
    const d = db([set(25, 20)]);
    d.players[1]!.active = false;
    const deactivated = model(d).rows.find((r) => r.id === "a1")!;
    const opened: OpenTarget[] = [];
    document.body.innerHTML = profileHtml(deactivated);
    const host = document.querySelector("[data-mate-map]") as HTMLElement;
    mountMateMap(host, deactivated);
    wireOpeners(document.body, (target) => opened.push(target));
    const nodes = [...host.querySelectorAll(".mate-node")] as SVGElement[];
    const gone = nodes.find((n) => n.querySelector(".mate-name")?.textContent === "Player A2")!;
    mouseClick(gone);
    expect(opened).toEqual([]);
  });

  it("still opens a ladder row, which was working before any of this", () => {
    const opened: OpenTarget[] = [];
    document.body.innerHTML = ladderViewHtml(m);
    wireOpeners(document.body, (target) => opened.push(target));
    mouseClick(document.querySelector("tr.row") as HTMLElement);
    expect(opened).toEqual([{ playerId: m.rows[0]!.id }]);
  });
});

/**
 * The session summary (#66): who took the evening, what it moved for everyone
 * who played, and which badges the evening awarded.
 */
describe("a session's summary", () => {
  const summaryOf = (sets: SetRecord[], closed = true) => model(db(sets, closed));

  /**
   * A second session, for the cases that must not be answered by the first.
   *
   * The fixture's first session is the earliest in the log, so **everyone who
   * plays it earns Day one** — which makes it useless for asking what a session
   * with nothing to award looks like.
   */
  const secondSession = (sets: SetRecord[]) => {
    const d = db([set(25, 20), set(20, 25)]);
    d.sessions.push({ ...d.sessions[0]!, id: "2026-12-06", label: "Sun 6 Dec", sets });
    const m = model(d);
    expect(m.sessions[0]!.id, "newest session first").toBe("2026-12-06");
    return m;
  };

  const click = (element: Element): void => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };

  it("names who won the most sets, with what it moved them", () => {
    // Side A takes two of three, so an A player took the session.
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(20, 25), set(25, 20)]).sessions[0]!,
    );

    const best = document.querySelector(".best");
    expect(best).not.toBeNull();
    expect(best?.textContent).toContain("Took the session");
    expect(best?.textContent).toContain("Won 2 of 3");
    expect(best?.querySelector(".best-move .delta")).not.toBeNull();
    // The figure is this session's own move, shown against where it started.
    expect(best?.querySelector(".best-move .sub")?.textContent).toMatch(/^\d{4} → \d{4}$/);
  });

  it("says 'all' rather than 'n of n' when the session was swept", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20), set(25, 20)]).sessions[0]!,
    );
    expect(document.querySelector(".best")?.textContent).toContain("Won all 3");
  });

  it("does not claim a session is taken while it is still being played", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20)], false).sessions[0]!,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("Ahead so far");
    expect(text).not.toContain("Took the session");
    expect(text).toContain("What it has moved so far");
  });

  it("names everyone who matched the win count, so a tie never reads as a mistake", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20), set(25, 20)]).sessions[0]!,
    );

    const also = (document.querySelector(".also-won")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(also).toContain("also won all 3");
    // Five named here plus the one in the header: the whole winning side.
    const named = SIX_A.filter((id) => also.includes(`Player ${id.toUpperCase()}`));
    expect(named).toHaveLength(5);
  });

  it("does not claim the others gained less when the whole side moved alike", () => {
    // A side that sweeps shares one expected score, so everyone on it moves by
    // the same amount and the tiebreak never reaches the rating at all.
    const m = summaryOf([set(25, 20), set(25, 20), set(25, 20)]);
    const { best, tiedWithBest } = m.sessions[0]!.summary;
    expect(tiedWithBest.every((line) => line.delta === best!.delta)).toBe(true);

    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    const also = (document.querySelector(".also-won")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(also).toContain("for the same move");
    expect(also).toContain("and then to the name");
    expect(also).not.toContain("gained less");
  });

  it("says who gained less when the move really did break the tie", () => {
    // "g" stands in for b1 in the first session, so b1 goes into the second
    // still provisional — a higher K, and a bigger move from the same results.
    const d = db([set(25, 20), set(20, 25)]);
    d.players.push({ id: "g", name: "Player G", active: true, seedRating: 1500 });
    d.sessions[0] = {
      ...d.sessions[0]!,
      attendees: [...SIX_A, "b2", "b3", "b4", "b5", "b6", "g"],
      sets: [
        {
          lineupSeq: 1,
          sideA: { players: SIX_A, points: 25 },
          sideB: { players: ["g", "b2", "b3", "b4", "b5", "b6"], points: 20 },
        },
      ],
    };
    d.sessions.push({
      ...d.sessions[0]!,
      id: "2026-12-06",
      label: "Sun 6 Dec",
      attendees: [...SIX_A, ...SIX_B],
      sets: [set(20, 25), set(20, 25)],
    });

    const m = model(d);
    const { best, tiedWithBest } = m.sessions[0]!.summary;
    expect(best?.id).toBe("b1");
    expect(tiedWithBest.length).toBeGreaterThan(0);

    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    const also = (document.querySelector(".also-won")?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(also).toContain("gained less");
    expect(also).toContain("ties go to the bigger rating move");
  });

  it("says nothing about ties when the best player was alone", () => {
    // A1 stays on the winning side for all three; the rest of A lose the middle
    // set, leaving a single three-set winner.
    const mixed = db([set(25, 20), set(20, 25), set(25, 20)]);
    mixed.sessions[0]!.sets[1] = {
      lineupSeq: 1,
      sideA: { players: ["a1", "b2", "b3", "b4", "b5", "b6"], points: 25 },
      sideB: { players: ["b1", "a2", "a3", "a4", "a5", "a6"], points: 20 },
    };
    document.body.innerHTML = sessionViewHtml(model(mixed).sessions[0]!);

    expect(document.querySelector(".best")?.textContent).toContain("Won all 3");
    expect(document.querySelector(".also-won")).toBeNull();
  });

  it("draws one bar per player credited with a set, signed by direction", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(20, 25), set(25, 20)]).sessions[0]!,
    );

    const rows = [...document.querySelectorAll(".move-row")];
    expect(rows).toHaveLength(12);
    expect(rows.filter((row) => row.querySelector(".bar.up")).length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.querySelector(".bar.down")).length).toBeGreaterThan(0);
    // Every row has exactly one bar, in exactly one direction.
    for (const row of rows) expect(row.querySelectorAll(".bar")).toHaveLength(1);
  });

  it("orders the bars by the move, biggest gain first", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(20, 25), set(25, 20)]).sessions[0]!,
    );

    const amounts = [...document.querySelectorAll(".move-row .amt")].map((cell) =>
      Number((cell.textContent ?? "").replace("+", "")),
    );
    expect(amounts).toEqual([...amounts].sort((x, y) => y - x));
  });

  it("scales the widest bar to half the track, so the two sides compare", () => {
    const m = summaryOf([set(25, 10), set(25, 10)]);
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);

    const widths = [...document.querySelectorAll<HTMLElement>(".bar")].map((bar) =>
      Number.parseFloat(bar.style.width),
    );
    expect(widths).toHaveLength(12);
    for (const width of widths) {
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThanOrEqual(50);
    }

    // The axis end-stop is a round number at or above the widest move.
    const scale = [...document.querySelectorAll(".axis .scale span")].map((s) => s.textContent);
    expect(scale[1]).toBe("0");
    const top = Number((scale[2] ?? "").replace("+", ""));
    expect(top % 10).toBe(0);
    expect(top).toBeGreaterThanOrEqual(m.sessions[0]!.summary.widestMove);
  });

  it("spells out who changed band, rather than leaving it to be spotted", () => {
    // Seeds run 1350/1500/1650 by index and bands start at 1275/1425/1575, so a
    // one-sided session pushes somebody across a threshold.
    const m = summaryOf([set(25, 10), set(25, 10), set(25, 10)]);
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);

    const note = [...document.querySelectorAll(".session-detail .foot")]
      .map((p) => p.textContent ?? "")
      .find((text) => text.includes("band"));
    const { bandUp, bandDown } = m.sessions[0]!.summary;
    expect(note).toBeDefined();
    if (bandUp.length > 0) expect(note).toContain("up a band");
    if (bandDown.length > 0) expect(note).toContain("down one");
    if (bandUp.length === 0 && bandDown.length === 0) {
      expect(note).toContain("Nobody changed band");
    }
  });

  it("lists the badges the session awarded, under the player who earned them", () => {
    // The first session in the log awards Day one to all twelve, and a side
    // that wins all three sets adds a Clean sweep on top.
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20), set(25, 20)]).sessions[0]!,
    );

    expect(document.body.textContent).toContain("New badges tonight");
    const rows = [...document.querySelectorAll(".earned-row")];
    expect(rows).toHaveLength(12);

    // Whoever had the biggest night is listed first, so the two badges come
    // before the one.
    const counts = rows.map((row) => row.querySelectorAll(".badge").length);
    expect(counts.slice(0, 6)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(counts.slice(6)).toEqual([1, 1, 1, 1, 1, 1]);
    for (const row of rows.slice(0, 6)) {
      expect(row.querySelector(".earned-who")?.textContent).toMatch(/^Player A\d$/);
      expect(row.textContent).toContain("Clean sweep");
      expect(row.textContent).toContain("Day one");
    }
    for (const row of rows.slice(6)) {
      expect(row.querySelector(".earned-who")?.textContent).toMatch(/^Player B\d$/);
      expect(row.textContent).not.toContain("Clean sweep");
    }
  });

  it("drops the badge section entirely when the session awarded nothing", () => {
    // Two sets cannot be a sweep (the rule needs three), and Day one has
    // already gone to the session before this one.
    const m = secondSession([set(25, 20), set(20, 25)]);
    expect(m.sessions[0]!.summary.anyNewBadges).toBe(false);

    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    expect(document.body.textContent).not.toContain("New badges tonight");
    expect(document.querySelectorAll(".earned-row")).toHaveLength(0);
    // The rest of the summary is still there — only the badges were dropped.
    expect(document.querySelector(".best")).not.toBeNull();
    expect(document.querySelectorAll(".move-row")).toHaveLength(12);
  });

  it("credits a badge to the session that earned it, not to every later one", () => {
    // Day one belongs to the first session alone, however many follow.
    const m = secondSession([set(25, 20), set(25, 20), set(25, 20)]);

    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);
    expect(document.body.textContent).not.toContain("Day one");
    expect(document.body.textContent).toContain("Clean sweep");

    document.body.innerHTML = sessionViewHtml(m.sessions[1]!);
    expect(document.body.textContent).toContain("Day one");
  });

  it("explains a badge on the session page the same way a profile does", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20), set(25, 20)]).sessions[0]!,
    );
    mountBadgeHelp(document.body);

    const chip = document.querySelector<HTMLElement>(".earned .badge[data-badge]")!;
    const slot = document.querySelector<HTMLElement>("[data-badge-how]")!;
    expect(slot.hidden).toBe(true);
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(slot.hidden).toBe(false);
    expect(slot.textContent).toContain("Win every set of a session");
  });

  it("shows no summary at all for a session with no sets", () => {
    document.body.innerHTML = sessionViewHtml(summaryOf([]).sessions[0]!);

    expect(document.querySelector(".best")).toBeNull();
    expect(document.querySelectorAll(".move-row")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("What the evening moved");
    expect(document.body.textContent).toContain("No sets recorded yet");
  });

  it("opens a player from the champion strip, a bar, and a badge row", () => {
    document.body.innerHTML = sessionViewHtml(
      summaryOf([set(25, 20), set(25, 20), set(25, 20)]).sessions[0]!,
    );
    const opened: OpenTarget[] = [];
    wireOpeners(document.body, (target) => opened.push(target));

    click(document.querySelector(".best") as HTMLElement);
    click(document.querySelector(".move-row") as HTMLElement);
    click(document.querySelector(".earned-who") as HTMLElement);

    expect(opened).toHaveLength(3);
    for (const target of opened) expect(target.playerId).toMatch(/^[ab]\d$/);
  });

  it("offers a share link to the page a chat client can actually preview", () => {
    const m = summaryOf([set(25, 20), set(20, 25)]);
    document.body.innerHTML = sessionViewHtml(m.sessions[0]!);

    const button = document.querySelector<HTMLElement>("[data-share]");
    expect(button?.textContent).toBe("Share");
    // The slug, not the session id: the id has colons and dots in it.
    expect(button?.dataset.share).toBe("2026-11-29");
  });

  it("builds the share URL under the site's base path", () => {
    expect(shareUrlFor("2026-12-13", "https://ososevych.github.io", "/teambalance/")).toBe(
      "https://ososevych.github.io/teambalance/s/2026-12-13.html",
    );
    // A base without its trailing slash must not produce a doubled path.
    expect(shareUrlFor("2026-12-13", "https://example.com", "/")).toBe(
      "https://example.com/s/2026-12-13.html",
    );
    expect(shareUrlFor("2026-12-13", "https://example.com", "")).toBe(
      "https://example.com/s/2026-12-13.html",
    );
  });

  it("opens the share sheet where there is one", () => {
    document.body.innerHTML = sessionViewHtml(summaryOf([set(25, 20)]).sessions[0]!);
    const shared: unknown[] = [];
    mountShare(document.body, (slug) => `https://x/${slug}`, {
      share: (data: ShareData) => {
        shared.push(data);
        return Promise.resolve();
      },
      clipboard: undefined as unknown as Clipboard,
    });

    click(document.querySelector("[data-share]") as HTMLElement);
    expect(shared).toEqual([{ url: "https://x/2026-11-29" }]);
  });

  it("copies the link where there is no share sheet, and says so", async () => {
    document.body.innerHTML = sessionViewHtml(summaryOf([set(25, 20)]).sessions[0]!);
    const copied: string[] = [];
    mountShare(document.body, (slug) => `https://x/${slug}`, {
      share: undefined as unknown as Navigator["share"],
      clipboard: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      } as Clipboard,
    });

    const button = document.querySelector<HTMLElement>("[data-share]")!;
    click(button);
    await Promise.resolve();
    expect(copied).toEqual(["https://x/2026-11-29"]);
    expect(button.textContent).toBe("Link copied");
  });

  it("does not treat a dismissed share sheet as a failure", async () => {
    document.body.innerHTML = sessionViewHtml(summaryOf([set(25, 20)]).sessions[0]!);
    mountShare(document.body, (slug) => `https://x/${slug}`, {
      share: () => Promise.reject(new Error("AbortError")),
      clipboard: undefined as unknown as Clipboard,
    });

    const button = document.querySelector<HTMLElement>("[data-share]")!;
    click(button);
    await Promise.resolve();
    await Promise.resolve();
    expect(button.textContent).toBe("Share");
  });

  it("has nothing to share from a session with no sets", () => {
    document.body.innerHTML = sessionViewHtml(summaryOf([]).sessions[0]!);
    expect(document.querySelector("[data-share]")).toBeNull();
  });

  it("derives the summary from the log, so a corrected score re-settles it", () => {
    const sweptIn = (m: ReturnType<typeof summaryOf>): string[] =>
      m.sessions[0]!.summary.lines
        .filter((line) => line.newBadges.some((badge) => badge.kind === "clean-sweep"))
        .map((line) => line.id);

    const swept = summaryOf([set(25, 20), set(25, 20), set(25, 20)]);
    expect(swept.sessions[0]!.summary.best?.setsWon).toBe(3);
    expect(sweptIn(swept).sort()).toEqual(SIX_A);

    // The last set was really a loss. The sweep goes with it, and so does the
    // three-set win count — nothing had to be migrated.
    const corrected = summaryOf([set(25, 20), set(25, 20), set(20, 25)]);
    expect(corrected.sessions[0]!.summary.best?.setsWon).toBe(2);
    expect(sweptIn(corrected)).toEqual([]);
  });
});

describe("Polar Night Christmas theme", () => {
  const m = () => model(db([set(25, 10), set(20, 25)]));

  it("swaps to the Christmas banner and snowdrift trim in christmas season", () => {
    document.body.innerHTML = ladderViewHtml(m(), "christmas");
    const img = document.querySelector<HTMLImageElement>(".hero-img");
    expect(img?.getAttribute("src")).toContain("court-christmas");
    expect(img?.getAttribute("srcset")).toContain("court-christmas");
    expect(img?.alt).toContain("Maria Sz.");
    expect(document.querySelector(".hero-snowdrift")).not.toBeNull();
    expect(document.querySelector(".hero .eyebrow")?.textContent).toContain("Kraków");
    expect(document.querySelector(".hero-line")?.textContent).toBe("Even sides, every Sunday.");

    document.body.innerHTML = ladderViewHtml(m(), "normal");
    expect(document.querySelector(".hero-snowdrift")).toBeNull();
  });

  it("renames Gold and Navy to Santas and Elves in session views", () => {
    const rebalanced = db([set(25, 10), set(20, 25)]);
    rebalanced.sessions[0]!.sets[1]!.lineupSeq = 2;
    rebalanced.sessions[0]!.lineups.push({ seq: 2, sideA: SIX_A, sideB: SIX_B });
    document.body.innerHTML = sessionViewHtml(model(rebalanced).sessions[0]!, "christmas");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Santas won");
    expect(text).toContain("Elves won");
    expect(text).toContain("Santas and Elves are the two sides of the court");
    expect(text).not.toContain("Gold");
    expect(text).not.toContain("Navy");
  });
});

