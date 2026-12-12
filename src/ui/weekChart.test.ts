/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { BLOCK_MAX, renderWeekChart, weekLabel } from "./weekChart.js";
import type { PlayedWeek } from "../core/weeks.js";

const week = (weekStart: string, sets: number, won: number, labels: string[] = ["Sunday"]): PlayedWeek => ({
  weekStart,
  sets,
  won,
  labels: sets > 0 ? labels : [],
  // One session id per label, so a merged week carries both.
  sessionIds: sets > 0 ? labels.map((l) => `${weekStart}:${l}`) : [],
});

/** `n` consecutive weeks from a Monday, each with the same shape. */
const run = (n: number, sets = 4, won = 2, from = "2026-09-07"): PlayedWeek[] =>
  Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * 86_400_000);
    return week(date.toISOString().slice(0, 10), sets, won);
  });

const parse = (svg: string): SVGSVGElement => {
  document.body.innerHTML = svg;
  return document.querySelector("svg") as SVGSVGElement;
};

describe("the week chart", () => {
  it("draws one block per set", () => {
    const svg = parse(renderWeekChart([week("2026-11-23", 5, 3)], { width: 400, height: 120 }).svg);
    expect(svg.querySelectorAll(".week-set")).toHaveLength(5);
  });

  it("marks won and lost sets by fill, not by colour", () => {
    // Form, not hue: --win against --loss is indistinguishable under
    // deuteranopia, so the class drives a solid fill or a hatch pattern.
    const svg = parse(renderWeekChart([week("2026-11-23", 5, 3)], { width: 400, height: 120 }).svg);
    expect(svg.querySelectorAll(".week-set.won")).toHaveLength(3);
    expect(svg.querySelectorAll(".week-set.lost")).toHaveLength(2);
    expect(svg.querySelector("#week-hatch")).not.toBeNull();
  });

  it("stacks the won sets at the foot, so solidity reads from the baseline up", () => {
    const svg = parse(renderWeekChart([week("2026-11-23", 4, 2)], { width: 400, height: 120 }).svg);
    const yOf = (sel: string): number[] =>
      [...svg.querySelectorAll(sel)].map((r) => Number(r.getAttribute("y")));
    // Lower on screen is a larger y, so every won block sits below every lost one.
    expect(Math.min(...yOf(".week-set.won"))).toBeGreaterThan(Math.max(...yOf(".week-set.lost")));
  });

  it("gives a week away a tick on the baseline rather than nothing", () => {
    // An empty column and the end of the data would otherwise look the same.
    const svg = parse(
      renderWeekChart([week("2026-11-23", 4, 2), week("2026-11-30", 0, 0)], { width: 400, height: 120 }).svg,
    );
    expect(svg.querySelectorAll(".week-away")).toHaveLength(1);
    expect(svg.querySelectorAll(".week-set")).toHaveLength(4);
  });

  it("gives every week a hit target, in order", () => {
    const svg = parse(renderWeekChart(run(8), { width: 400, height: 120 }).svg);
    const hits = [...svg.querySelectorAll(".week-hit")];
    expect(hits).toHaveLength(8);
    expect(hits.map((h) => (h as SVGElement).dataset.week)).toEqual(
      ["0", "1", "2", "3", "4", "5", "6", "7"],
    );
  });

  it("links a played week to its session", () => {
    const svg = parse(renderWeekChart([week("2026-11-23", 4, 2)], { width: 400, height: 120 }).svg);
    const hit = svg.querySelector(".week-hit") as SVGElement;
    expect(hit.dataset.session).toBe("2026-11-23:Sunday");
    expect(hit.classList.contains("openable")).toBe(true);
    expect(hit.getAttribute("role")).toBe("button");
    expect(hit.getAttribute("aria-label")).toMatch(/^Open /);
  });

  it("links the first session when two fell in one week", () => {
    const merged = week("2026-11-23", 4, 2, ["Saturday 28 Nov", "Sunday 29 Nov"]);
    const svg = parse(renderWeekChart([merged], { width: 400, height: 120 }).svg);
    expect((svg.querySelector(".week-hit") as SVGElement).dataset.session).toBe(
      "2026-11-23:Saturday 28 Nov",
    );
  });

  it("leaves a week away unlinked, because there is nothing to open", () => {
    const svg = parse(
      renderWeekChart([week("2026-11-23", 4, 2), week("2026-11-30", 0, 0)], { width: 400, height: 120 }).svg,
    );
    const hits = [...svg.querySelectorAll(".week-hit")] as SVGElement[];
    expect(hits[1]!.dataset.session).toBeUndefined();
    expect(hits[1]!.classList.contains("openable")).toBe(false);
    expect(hits[1]!.getAttribute("role")).toBe("img");
    // ...but it still reads out as a week away.
    expect(hits[1]!.getAttribute("aria-label")).toMatch(/^Away/);
  });

  it("fills a transparent hit target, because an unfilled SVG rect paints black", () => {
    const svg = parse(renderWeekChart(run(4), { width: 400, height: 120 }).svg);
    for (const hit of svg.querySelectorAll(".week-hit")) {
      expect(hit.getAttribute("fill")).toBe("transparent");
    }
  });

  it("keeps a block the same height on every profile, so two players compare", () => {
    // Deliberately NOT normalised per chart. If each chart scaled to its own
    // busiest week, somebody whose best week was two sets would draw the same
    // full-height column as somebody who played eight.
    const busy = parse(renderWeekChart(run(4, 8, 4), { width: 400, height: 120 }).svg);
    const quiet = parse(renderWeekChart(run(4, 2, 1), { width: 400, height: 120 }).svg);
    const tallest = (svg: SVGSVGElement): number =>
      Math.max(...[...svg.querySelectorAll(".week-set")].map((r) => Number(r.getAttribute("height"))));
    const columnTop = (svg: SVGSVGElement): number =>
      Math.min(...[...svg.querySelectorAll(".week-set")].map((r) => Number(r.getAttribute("y"))));
    // Same block height in both; the quiet player's column is genuinely shorter.
    expect(tallest(quiet)).toBeCloseTo(BLOCK_MAX - 2.5, 1);
    expect(columnTop(quiet)).toBeGreaterThan(columnTop(busy));
  });

  it("shrinks the blocks only when a busy week would overflow", () => {
    const svg = parse(renderWeekChart([week("2026-11-23", 20, 10)], { width: 400, height: 120 }).svg);
    const heights = [...svg.querySelectorAll(".week-set")].map((r) => Number(r.getAttribute("height")));
    expect(Math.max(...heights)).toBeLessThan(BLOCK_MAX);
  });

  it("keeps every block inside the frame", () => {
    const H = 120;
    const svg = parse(renderWeekChart(run(30, 7, 3), { width: 500, height: H }).svg);
    for (const rect of svg.querySelectorAll(".week-set")) {
      const y = Number(rect.getAttribute("y"));
      const h = Number(rect.getAttribute("height"));
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + h).toBeLessThanOrEqual(H);
    }
  });

  it("grows wider than its host rather than shaving columns to nothing", () => {
    // Sixty weeks in 300px would be 5px a column. It scrolls instead.
    const { svg } = renderWeekChart(run(60), { width: 300, height: 120 });
    expect(Number(parse(svg).getAttribute("width"))).toBeGreaterThan(300);
  });

  it("fills its host when there are only a few weeks", () => {
    const { svg } = renderWeekChart(run(3), { width: 400, height: 120 });
    expect(Number(parse(svg).getAttribute("width"))).toBe(400);
  });

  it("labels a month once, where the month turns over", () => {
    // Nine weeks from 7 Sep spans Sep, Oct and Nov.
    const svg = parse(renderWeekChart(run(9), { width: 500, height: 120 }).svg);
    const months = [...svg.querySelectorAll("text.axis")].map((t) => t.textContent);
    expect(months).toEqual(["Sep", "Oct", "Nov"]);
  });

  it("drops the month labels rather than piling them up when columns get thin", () => {
    const svg = parse(renderWeekChart(run(60), { width: 300, height: 120 }).svg);
    expect(svg.querySelectorAll("text.axis")).toHaveLength(0);
  });

  it("says so rather than drawing an empty frame when there are no weeks", () => {
    const svg = parse(renderWeekChart([], { width: 400, height: 120 }).svg);
    expect(svg.querySelectorAll(".week-set")).toHaveLength(0);
    expect(svg.querySelector(".week-empty")?.textContent).toMatch(/first set played/i);
  });

  it("points the tooltip at the top of the column it describes", () => {
    const { at } = renderWeekChart(run(5), { width: 400, height: 120 });
    const first = at(0);
    const second = at(1);
    expect(second.x).toBeGreaterThan(first.x);
    expect(first.y).toBeLessThan(120);
  });
});

describe("a week in words", () => {
  it("names the session, the sets and the wins", () => {
    expect(weekLabel(week("2026-11-23", 5, 3, ["Sunday 29 Nov"]))).toBe("Sunday 29 Nov — 5 sets, 3 won");
  });

  it("says away, with the date, for a week off", () => {
    expect(weekLabel(week("2026-11-23", 0, 0))).toBe("Away, week of 23 Nov");
  });

  it("says “1 set” rather than “1 sets”", () => {
    expect(weekLabel(week("2026-11-23", 1, 1, ["Sunday 29 Nov"]))).toContain("1 set,");
  });

  it("joins two sessions that fell in one week", () => {
    expect(weekLabel(week("2026-11-23", 4, 2, ["Saturday 28 Nov", "Sunday 29 Nov"]))).toContain(
      "Saturday 28 Nov · Sunday 29 Nov",
    );
  });

  it("escapes a session label that could close a tag", () => {
    const nasty = week("2026-11-23", 1, 1, ["</text><script>bad()</script>"]);
    const { svg } = renderWeekChart([nasty], { width: 400, height: 120 });
    expect(svg).not.toContain("<script>");
  });
});
