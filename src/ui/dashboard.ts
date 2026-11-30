import { deriveAchievements, streakTier, type PlayerAchievements } from "../core/badges.js";
import { replayAll } from "../core/replay.js";
import { starString } from "../core/stars.js";
import type { PlayerId, RatingPoint, Standing } from "../core/types.js";
import { renderChart, runsOf } from "./chart.js";
import type { PublicDb } from "../storage/publicRead.js";

/**
 * The player-facing dashboard: a ranked pool table, and a profile per player.
 *
 * Read-only by construction. This module imports nothing from the write path,
 * so there is no code here that could reach for the organizer's token even by
 * accident (#33, and the credential boundary from #10).
 *
 * Variant A of the prototype (#31): the curve is the reason the page exists, so
 * it gets the room, and session history sits beneath it as a compact table.
 */

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();

const signed = (value: number): string => (value > 0 ? `+${String(value)}` : String(value));

const starsHtml = (stars: number): string =>
  `<span class="stars" aria-label="${String(stars)} of 5 stars">${starString(stars)}</span>`;

const fireHtml = (streak: number, compact: boolean): string => {
  const tier = streakTier(streak);
  if (tier === 0) return "";
  const flames = compact ? "🔥" : "🔥".repeat(tier);
  return `<span class="fire" title="${String(streak)} sets won in a row">${flames}${String(streak)}</span>`;
};

interface Row {
  id: PlayerId;
  name: string;
  seed: number;
  standing: Standing;
  curve: RatingPoint[];
  achievements: PlayerAchievements;
}

export interface DashboardModel {
  rows: Row[];
  openSessionLabel: string | null;
  fetchedAt: Date;
  source: PublicDb["source"];
}

export function buildModel(loaded: PublicDb): DashboardModel {
  const { db } = loaded;
  const { standings, histories } = replayAll(db);
  const achievements = deriveAchievements(db);

  const rows: Row[] = db.players
    .filter((player) => player.active)
    .map((player) => ({
      id: player.id,
      name: player.name,
      seed: player.seedRating,
      standing: standings.get(player.id) ?? { rating: player.seedRating, setsPlayed: 0, stars: 3 },
      curve: histories.get(player.id) ?? [],
      achievements: achievements.get(player.id) ?? { badges: [], streak: 0, longestStreak: 0 },
    }))
    .sort((a, b) => b.standing.rating - a.standing.rating || a.name.localeCompare(b.name));

  const open = db.sessions.find((session) => session.closedAt === null);

  return {
    rows,
    openSessionLabel: open ? open.label : null,
    fetchedAt: loaded.fetchedAt,
    source: loaded.source,
  };
}

const timeOf = (date: Date): string =>
  date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** The live banner. An in-progress session is visible (premise 9) and must say
 *  so, because a rating mid-evening is genuinely unsettled, not merely fresh. */
function liveHtml(model: DashboardModel): string {
  if (model.openSessionLabel === null) return "";
  return `<div class="live">
      <span class="pulse" aria-hidden="true"></span>
      <strong>${esc(model.openSessionLabel)} is being played right now.</strong>
      Ratings move with every set, so these will keep changing tonight.
    </div>`;
}

function ladderHtml(model: DashboardModel): string {
  if (model.rows.length === 0) {
    return `<p class="empty">No players yet.</p>`;
  }
  const rows = model.rows
    .map((row, index) => {
      const played = row.standing.setsPlayed;
      return `<tr class="row" data-player="${esc(row.id)}" tabindex="0" role="button" aria-label="Open ${esc(row.name)}">
        <td class="rank">${String(index + 1)}</td>
        <td class="who">
          <span class="avatar" aria-hidden="true">${esc(initialsOf(row.name))}</span>
          <span class="who-text"><span class="nm">${esc(row.name)}</span>${fireHtml(row.achievements.streak, true)}
            <span class="sub">${played === 0 ? "not played yet" : `${String(played)} ${played === 1 ? "set" : "sets"}`}</span></span>
        </td>
        <td class="band">${starsHtml(row.standing.stars)}</td>
        <td class="rating">${String(row.standing.rating)}</td>
      </tr>`;
    })
    .join("");

  return `<div class="scroll-x"><table class="ladder">
      <thead><tr><th class="rank">#</th><th>Player</th><th>Band</th><th class="rating">Rating</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

function historyHtml(row: Row): string {
  const runs = runsOf(row.curve);
  if (runs.length === 0) return `<p class="empty">No sets played yet.</p>`;

  const body = [...runs]
    .reverse()
    .map((run) => {
      const points = row.curve.slice(run.from, run.to + 1);
      const won = points.filter((p) => p.won).length;
      const start = run.from === 0 ? row.seed : (row.curve[run.from - 1] as RatingPoint).rating;
      const end = (points[points.length - 1] as RatingPoint).rating;
      const move = end - start;
      const bandBefore = run.from === 0 ? row.standing.stars : (row.curve[run.from - 1] as RatingPoint).stars;
      const bandAfter = (points[points.length - 1] as RatingPoint).stars;
      const pills = points
        .map(
          (p) =>
            `<span class="pill ${p.won ? "w" : "l"}" title="${signed(p.delta)}">${p.won ? "W" : "L"}</span>`,
        )
        .join("");
      return `<tr>
        <td><div class="nm">${esc(run.label)}</div><div class="sub">${String(won)}–${String(points.length - won)}</div></td>
        <td><div class="pills">${pills}</div></td>
        <td class="rating"><div class="nm">${String(end)}</div><div class="delta ${move >= 0 ? "up" : "down"}">${signed(move)}</div></td>
        <td class="band">${starsHtml(bandAfter)}${
          bandAfter !== bandBefore
            ? `<div class="delta ${bandAfter > bandBefore ? "up" : "down"}">${bandAfter > bandBefore ? "▲" : "▼"} ${String(bandBefore)}→${String(bandAfter)}</div>`
            : ""
        }</td>
      </tr>`;
    })
    .join("");

  return `<div class="scroll-x"><table class="history">
      <thead><tr><th>Session</th><th>Sets</th><th class="rating">Rating</th><th class="band">Band</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

function badgesHtml(row: Row): string {
  if (row.achievements.badges.length === 0) {
    return `<p class="empty">No badges yet. They are worked out from the set log, so they appear on their own.</p>`;
  }
  const icon: Record<string, string> = {
    "clean-sweep": "🧹",
    "giant-killer": "🗡️",
    "held-the-line": "🛡️",
    demolition: "💥",
    "longest-streak": "🔥",
  };
  // Collapse repeats into one badge with a count rather than a wall of copies.
  const seen = new Map<string, { label: string; count: number }>();
  for (const badge of row.achievements.badges) {
    const existing = seen.get(badge.kind);
    if (existing) existing.count += badge.count;
    else seen.set(badge.kind, { label: badge.label, count: badge.count });
  }
  return `<div class="badges">${[...seen]
    .map(
      ([kind, badge]) =>
        `<span class="badge">${icon[kind] ?? "🏅"} ${esc(badge.label)}${
          badge.count > 1 && kind !== "longest-streak" ? ` ×${String(badge.count)}` : ""
        }</span>`,
    )
    .join("")}</div>`;
}

export function profileHtml(row: Row): string {
  return `<div class="profile">
      <button class="back" data-back>← The pool</button>
      <div class="phead">
        <span class="avatar big" aria-hidden="true">${esc(initialsOf(row.name))}</span>
        <div class="phead-main">
          <h1>${esc(row.name)}</h1>
          <div class="sub">${starsHtml(row.standing.stars)} ${fireHtml(row.achievements.streak, false)}</div>
        </div>
        <div class="phead-rating">
          <div class="big-number">${String(row.standing.rating)}</div>
          <div class="sub">rating</div>
        </div>
      </div>
      <div class="card chart-card"><div class="chart-host" data-chart></div></div>
      <h2>Badges</h2>
      ${badgesHtml(row)}
      <h2>Session history</h2>
      ${historyHtml(row)}
    </div>`;
}

export function ladderViewHtml(model: DashboardModel): string {
  return `<div class="pool">
      <header class="masthead">
        <div>
          <div class="eyebrow">Sunday volleyball · Kraków</div>
          <h1>The pool</h1>
        </div>
      </header>
      ${liveHtml(model)}
      ${ladderHtml(model)}
      <p class="foot">Tap anyone for their rating curve, badges and session history.
        Updated ${timeOf(model.fetchedAt)}${model.source === "raw" ? " (cached, up to five minutes old)" : ""}.</p>
    </div>`;
}

/** Wire the chart's crosshair and tooltip. Pointer and touch both. */
export function mountChart(host: HTMLElement, row: Row): void {
  const width = Math.max(300, Math.min(host.clientWidth || 340, 900));
  const height = width < 520 ? 260 : 300;
  const { svg, geometry } = renderChart(row.curve, row.seed, {
    width,
    height,
    dots: row.curve.length <= 40,
  });

  if (row.curve.length === 0) {
    host.innerHTML = `<p class="empty">The curve starts at the first set played.</p>`;
    return;
  }

  host.innerHTML = `${svg}<div class="tip" hidden></div>`;
  const svgEl = host.querySelector("svg");
  const tip = host.querySelector(".tip");
  const crosshair = host.querySelector(".crosshair");
  if (!svgEl || !(tip instanceof HTMLElement) || !crosshair) return;

  const show = (index: number): void => {
    const point = row.curve[index];
    if (!point) return;
    const { x, y } = geometry.at(index);
    crosshair.setAttribute("x1", String(x));
    crosshair.setAttribute("x2", String(x));
    crosshair.setAttribute("opacity", "0.5");
    const setNumber = index - runsOf(row.curve).find((r) => index >= r.from && index <= r.to)!.from + 1;
    tip.innerHTML = `<span class="tip-rating">${String(point.rating)} <span class="tip-delta">${signed(point.delta)}</span></span>
      set ${String(setNumber)} · ${esc(point.sessionLabel)} · ${point.won ? "won" : "lost"}`;
    tip.hidden = false;
    const left = Math.max(2, Math.min(x - tip.offsetWidth / 2, host.clientWidth - tip.offsetWidth - 2));
    tip.style.left = `${String(left)}px`;
    tip.style.top = `${String(Math.max(0, y - tip.offsetHeight - 12))}px`;
  };
  const hide = (): void => {
    tip.hidden = true;
    crosshair.setAttribute("opacity", "0");
  };

  svgEl.querySelectorAll(".hit").forEach((hit) => {
    const index = Number((hit as SVGElement).dataset.index);
    hit.addEventListener("mouseenter", () => show(index));
    hit.addEventListener("touchstart", () => show(index), { passive: true });
  });
  svgEl.addEventListener("mouseleave", hide);
  svgEl.addEventListener("touchend", () => setTimeout(hide, 2000), { passive: true });
}

export type { Row };
