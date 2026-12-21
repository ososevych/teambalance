import {
  DEMOLITION_MARGIN,
  deriveAchievements,
  nextMilestone,
  OUTGREW_SEED_MARGIN,
  REGULAR_SESSIONS,
  SESSION_MILESTONES,
  SET_MILESTONES,
  STREAK_TIERS,
  streakTier,
  SWEEP_MIN_SETS,
  WELL_TRAVELLED_MATES,
  type BadgeKind,
  type PlayerAchievements,
} from "../core/badges.js";
import { MATES_SHOWN, mateCounts, mateWins, tiesFor } from "../core/mates.js";
import { effectiveStrength, expectedScore, mean, missingPlayers, onCourt } from "../core/rating.js";
import { replayAll } from "../core/replay.js";
import {
  deriveSessionSummaries,
  type PlayerSessionLine,
  type SessionSummary,
} from "../core/sessionSummary.js";
import { starString } from "../core/stars.js";
import { slugsFor } from "../share/slug.js";
// Imported rather than hard-coded so Vite hashes them: the band is the heaviest
// thing the page loads, and a hashed name is what lets it be cached forever.
//
// The cost is that **this module now only loads under Vite**. Plain Node — a
// `tsx` script, say — cannot resolve a `.webp` import and fails outright. The
// tests are fine (vitest is Vite) and `scripts/buildShare.ts` is fine because
// it imports from `core/` and `share/` and never from here. Keep it that way:
// a build script that reaches for this module will not run.
import courtNarrow from "../../assets/home/court-800.webp";
import courtWide from "../../assets/home/court-1600.webp";
import courtChristmasNarrow from "../../assets/home/court-christmas-800.webp";
import courtChristmasWide from "../../assets/home/court-christmas-1600.webp";
import type { PlayerId, RatingPoint, Standing } from "../core/types.js";
import { attendanceOf, derivePlayedWeeks, type PlayedWeek } from "../core/weeks.js";
import { renderChart, runsOf } from "./chart.js";
import { mateMapFrame, renderMateMap, winTierOf, type MateMapTie } from "./mateMap.js";
import { teamNames, type Season } from "./season.js";
import { renderWeekChart, weekLabel } from "./weekChart.js";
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

/** "a", "a and b", "a, b and c" — so a tie reads as a sentence. */
const listOf = (items: string[]): string =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1] as string}`;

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
  /** Closest mates, strongest first. Already trimmed to what a map can show. */
  mates: MateMapTie[];
  /** Dense run of weeks from this player's first set to the latest in the log. */
  weeks: PlayedWeek[];
}

/** One credited player's part in one set. */
interface SetPlayer {
  id: PlayerId;
  name: string;
  delta: number;
}

interface SetView {
  index: number;
  lineupSeq: number;
  points: [number, number];
  sides: [SetPlayer[], SetPlayer[]];
  /** Which side was a player down, if either. Never both. */
  shortHanded: "a" | "b" | null;
  winner: "a" | "b";
  /** Each side's win probability *before* the set, from the ratings as they
   *  stood then. Sums to 1. */
  expected: [number, number];
}

export interface SessionView {
  id: string;
  label: string;
  closed: boolean;
  attendeeCount: number;
  lineupCount: number;
  sets: SetView[];
  /** Who took the evening, what it moved, and what it awarded (#66). */
  summary: SessionSummary;
  /**
   * Name of this session's share page, `s/<slug>.html`.
   *
   * The page the app is running on cannot be shared usefully — a chat client
   * reads `<head>` and never runs this script, so `?session=…` previews as the
   * site's front page. `scripts/buildShare.ts` writes a real page per session;
   * this is how the share button finds it.
   */
  shareSlug: string;
}

export interface DashboardModel {
  rows: Row[];
  sessions: SessionView[];
  openSessionLabel: string | null;
  fetchedAt: Date;
  source: PublicDb["source"];
}

export function buildModel(loaded: PublicDb): DashboardModel {
  const { db } = loaded;
  const { standings, histories } = replayAll(db);
  const achievements = deriveAchievements(db);
  const nameOf = new Map(db.players.map((player) => [player.id, player.name]));

  // Per-set rating moves, keyed so a session view can look up what a set did
  // to each player. The curve already carries them, so there is no second
  // derivation of how a rating moves.
  //
  // It also gives the ratings as they stood *before* each set for free: a point
  // records the rating after the set and the move that produced it, so
  // `rating - delta` is the pre-set value. That is what the win probabilities
  // are computed from — no prefix replay, and no chance of disagreeing with
  // the rating the set actually awarded.
  const moves = new Map<string, { rating: number; delta: number }>();
  for (const [id, curve] of histories) {
    for (const point of curve) {
      moves.set(`${id}|${point.sessionId}|${String(point.setIndex)}`, {
        rating: point.rating,
        delta: point.delta,
      });
    }
  }
  const seedOf = new Map(db.players.map((player) => [player.id, player.seedRating]));

  // Derived once for the whole document rather than per session view: asking
  // what a session *awarded* means deriving the badges at both its boundaries,
  // which walks every prefix of the log. See `sessionSummary.ts`.
  const summaries = deriveSessionSummaries(db);
  const emptySummary = (id: string): SessionSummary => ({
    sessionId: id,
    best: null,
    tiedWithBest: [],
    lines: [],
    widestMove: 0,
    bandUp: [],
    bandDown: [],
    anyNewBadges: false,
  });

  // Computed over the log's own order, because that is the order slug
  // collisions resolve in — the reversed list below would swap which of two
  // sessions on one afternoon gets the bare date.
  const slugs = slugsFor(db.sessions);

  const sessions: SessionView[] = [...db.sessions]
    .reverse()
    .map((session) => ({
      id: session.id,
      label: session.label,
      closed: session.closedAt !== null,
      attendeeCount: session.attendees.length,
      lineupCount: session.lineups.length,
      summary: summaries.get(session.id) ?? emptySummary(session.id),
      shareSlug: slugs.get(session.id) ?? session.id,
      sets: session.sets.map((set, index) => {
        const move = (id: PlayerId) => moves.get(`${id}|${session.id}|${String(index)}`);
        const side = (players: PlayerId[]): SetPlayer[] =>
          players.map((id) => ({
            id,
            name: nameOf.get(id) ?? id,
            delta: move(id)?.delta ?? 0,
          }));
        /** What this player was rated going into the set. */
        const before = (id: PlayerId): number => {
          const point = move(id);
          return point ? point.rating - point.delta : (seedOf.get(id) ?? 1500);
        };

        const aCourt = onCourt(set.sideA.players.length, session.playersOnCourt);
        const bCourt = onCourt(set.sideB.players.length, session.playersOnCourt);
        const aStrength = effectiveStrength(
          mean(set.sideA.players.map(before)),
          missingPlayers(aCourt, bCourt),
        );
        const bStrength = effectiveStrength(
          mean(set.sideB.players.map(before)),
          missingPlayers(bCourt, aCourt),
        );
        const expectedA = expectedScore(aStrength, bStrength);

        return {
          index,
          lineupSeq: set.lineupSeq,
          points: [set.sideA.points, set.sideB.points] as [number, number],
          sides: [side(set.sideA.players), side(set.sideB.players)] as [SetPlayer[], SetPlayer[]],
          shortHanded: aCourt < bCourt ? ("a" as const) : bCourt < aCourt ? ("b" as const) : null,
          winner: set.sideA.points > set.sideB.points ? ("a" as const) : ("b" as const),
          expected: [expectedA, 1 - expectedA] as [number, number],
        };
      }),
    }));

  // Who plays with whom, and each player's weeks. Both are one pass over the
  // log for the whole pool, so they are derived once here rather than per
  // profile — a profile is opened far more often than the data changes.
  const ties = mateCounts(db);
  const wins = mateWins(db);
  const playedWeeks = derivePlayedWeeks(db);
  // Whose profile the pool actually holds. A deactivated mate still shows on
  // the map but cannot be opened, because there is no row to open.
  const openable = new Set(db.players.filter((player) => player.active).map((player) => player.id));

  const rows: Row[] = db.players
    .filter((player) => player.active)
    .map((player) => {
      const curve = histories.get(player.id) ?? [];
      const mates = tiesFor(ties, player.id, curve.length, wins)
        .slice(0, MATES_SHOWN)
        .map((tie) => ({
          ...tie,
          name: nameOf.get(tie.id) ?? tie.id,
          openable: openable.has(tie.id),
        }));
      return {
        id: player.id,
        name: player.name,
        seed: player.seedRating,
        standing: standings.get(player.id) ?? { rating: player.seedRating, setsPlayed: 0, stars: 3 },
        curve,
        achievements: achievements.get(player.id) ?? {
          badges: [],
          streak: 0,
          longestStreak: 0,
          setsPlayed: 0,
          sessionsAttended: 0,
        },
        // Mates keep their names here, where the roster is in scope, so the
        // renderer never has to resolve an id.
        mates,
        weeks: playedWeeks.get(player.id) ?? [],
      };
    })
    .sort((a, b) => b.standing.rating - a.standing.rating || a.name.localeCompare(b.name));

  const open = db.sessions.find((session) => session.closedAt === null);

  return {
    rows,
    sessions,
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

/**
 * Who has a measured rating, and who is still only carrying their seed.
 *
 * A player with no sets has nothing but the organizer's hand-assigned starting
 * level — an input, not a result. Ranking that against earned ratings lets a
 * newcomer seeded high sit above people who have actually played, and puts the
 * organizer's guess about someone who never came on public display. So they
 * are kept off the table and named separately, without a number or a place.
 */
export function splitPool(rows: Row[]): { rated: Row[]; waiting: Row[] } {
  return {
    rated: rows.filter((row) => row.standing.setsPlayed > 0),
    waiting: rows
      .filter((row) => row.standing.setsPlayed === 0)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function poolCountHtml(model: DashboardModel): string {
  const { rated, waiting } = splitPool(model.rows);
  if (rated.length === 0 && waiting.length === 0) return "";
  const parts = [`${String(rated.length)} rated`];
  if (waiting.length > 0) parts.push(`${String(waiting.length)} waiting for their first set`);
  return `<p class="sub pool-count" data-pool-count>${parts.join(" · ")}</p>`;
}

function waitingHtml(waiting: Row[]): string {
  if (waiting.length === 0) return "";
  const names = waiting
    .map(
      (row) =>
        `<button class="waiting-player" type="button" data-player="${esc(row.id)}" aria-label="Open ${esc(row.name)}">
          <span class="avatar" aria-hidden="true">${esc(initialsOf(row.name))}</span>
          <span class="nm">${esc(row.name)}</span>
        </button>`,
    )
    .join("");
  return `<details class="waiting" data-waiting>
      <summary>Not played yet · ${String(waiting.length)}</summary>
      <p class="foot">On the list, but no sets yet — so no rating to rank. They join the table
        after their first set.</p>
      <div class="waiting-list">${names}</div>
    </details>`;
}

function ladderHtml(model: DashboardModel): string {
  if (model.rows.length === 0) {
    return `<p class="empty">No players yet.</p>`;
  }
  const { rated, waiting } = splitPool(model.rows);
  if (rated.length === 0) {
    return `<p class="empty">Nobody has played a set yet.</p>${waitingHtml(waiting)}`;
  }
  const rows = rated
    .map((row, index) => {
      const played = row.standing.setsPlayed;
      return `<tr class="row" data-player="${esc(row.id)}" tabindex="0" role="button" aria-label="Open ${esc(row.name)}">
        <td class="rank">${String(index + 1)}</td>
        <td class="who">
          <span class="avatar" aria-hidden="true">${esc(initialsOf(row.name))}</span>
          <span class="who-text"><span class="nm">${esc(row.name)}</span>${fireHtml(row.achievements.streak, true)}
            <span class="sub">${String(played)} ${played === 1 ? "set" : "sets"}</span></span>
        </td>
        <td class="band">${starsHtml(row.standing.stars)}</td>
        <td class="rating">${String(row.standing.rating)}</td>
      </tr>`;
    })
    .join("");

  return `<div class="scroll-x"><table class="ladder">
      <thead><tr><th class="rank">#</th><th>Player</th><th>Band</th><th class="rating">Rating</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${waitingHtml(waiting)}`;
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
      const sessionId = (points[0] as RatingPoint).sessionId;
      return `<tr class="row" data-session="${esc(sessionId)}" tabindex="0" role="button" aria-label="Open ${esc(run.label)}">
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

const BADGE_ICON: Record<BadgeKind, string> = {
  "clean-sweep": "🧹",
  "held-the-line": "🛡️",
  demolition: "💥",
  "longest-streak": "🔥",
  "outgrew-seed": "📈",
  "well-travelled": "🧭",
  "day-one": "🪨",
  regular: "📅",
  "sets-played": "🏐",
  "sessions-played": "🎟️",
};

/**
 * How each badge is earned, in the player's words.
 *
 * **Built from the rule's own constants**, not retyped numbers, so the
 * explanation on the page cannot drift from the code that awards the badge —
 * which is the usual way help text starts lying.
 */
const BADGE_HOW: Record<BadgeKind, string> = {
  "clean-sweep": `Win every set of a session, where the session ran at least ${String(SWEEP_MIN_SETS)} sets. It follows you rather than your team: if the teams are rebalanced halfway through, you have to keep winning on the new side too.`,
  "held-the-line": `Win a set while your side was a player short. Playing a man down is harder, and the rating already gives you credit for it — this is the badge for actually pulling it off.`,
  demolition: `Win a set by ${String(DEMOLITION_MARGIN)} points or more, so 25–10 or wider. Rare on purpose: the balancer works hard to stop sets finishing like that, and none has yet.`,
  "longest-streak": `Win ${String(STREAK_TIERS[0])} sets in a row. Only a loss breaks a run — missing a Sunday does not, so you can pick it up where you left off. ${String(STREAK_TIERS[1])} and ${String(STREAK_TIERS[2])} in a row add more flames.`,
  "outgrew-seed": `Climb ${String(OUTGREW_SEED_MARGIN)} points above the starting level you were given — a whole band. It means you were placed too low at the start, and the results have said so.`,
  "well-travelled": `Share a side with ${String(WELL_TRAVELLED_MATES)} different team-mates. The reshuffling is what makes these ratings work at all, so this one rewards having played with everybody.`,
  "day-one": `Play in the very first recorded session. Nobody can earn this one any more.`,
  regular: `Turn up for ${String(REGULAR_SESSIONS)} sessions in a row. Counted in sessions that were actually played, so a week nobody booked will not break your run.`,
  "sets-played": `Play ${String(SET_MILESTONES[0])} sets, then ${String(SET_MILESTONES[1])} and ${String(SET_MILESTONES[2])}. Won or lost makes no difference — every set you are on court for counts, and nobody can take it back.`,
  "sessions-played": `Turn up for ${String(SESSION_MILESTONES[0])} sessions in total, then ${String(SESSION_MILESTONES[1])} and ${String(SESSION_MILESTONES[2])}. Unlike Regular, a missed Sunday does not reset anything — it just waits for you.`,
};

/** Collapse repeats into one chip with a count rather than a wall of copies. */
const collapseBadges = (row: Row): Array<[BadgeKind, { label: string; count: number }]> => {
  const seen = new Map<BadgeKind, { label: string; count: number }>();
  for (const badge of row.achievements.badges) {
    const existing = seen.get(badge.kind);
    if (existing) existing.count += badge.count;
    else seen.set(badge.kind, { label: badge.label, count: badge.count });
  }
  return [...seen];
};

/** Badges whose label already carries their number must not also get a ×n. */
const LABEL_CARRIES_COUNT = new Set<BadgeKind>([
  "longest-streak",
  "well-travelled",
  "regular",
  "sets-played",
  "sessions-played",
]);

export const badgeChipHtml = (kind: BadgeKind, label: string, count: number): string =>
  `<button class="badge" type="button" data-badge="${kind}" aria-expanded="false">${
    BADGE_ICON[kind]
  } ${esc(label)}${count > 1 && !LABEL_CARRIES_COUNT.has(kind) ? ` ×${String(count)}` : ""}</button>`;

/**
 * The next milestone or two, and how far off. The one line on the profile that
 * is about nothing but turning up, so it is shown to everyone, every time —
 * including a player with no badges yet, who needs it most.
 */
function nextUpHtml(row: Row): string {
  const parts: string[] = [];
  const sets = nextMilestone(SET_MILESTONES, row.achievements.setsPlayed);
  if (sets) {
    parts.push(
      `${BADGE_ICON["sets-played"]} ${String(sets.target)} sets — ${String(sets.toGo)} to go`,
    );
  }
  const sessions = nextMilestone(SESSION_MILESTONES, row.achievements.sessionsAttended);
  if (sessions) {
    parts.push(
      `${BADGE_ICON["sessions-played"]} ${String(sessions.target)} sessions — ${String(sessions.toGo)} to go`,
    );
  }
  if (parts.length === 0) return "";
  return `<p class="next-up" data-next-up><span class="next-up-label">Next up:</span> ${parts.join(" · ")}</p>`;
}

function badgesHtml(row: Row): string {
  if (row.achievements.badges.length === 0) {
    return `<p class="empty">No badges yet. They are worked out from the set log, so they turn up on their own —
      <button class="inline-link" type="button" data-view="about">see what there is to get</button>.</p>
    ${nextUpHtml(row)}`;
  }
  return `<div class="badges">${collapseBadges(row)
    .map(([kind, badge]) => badgeChipHtml(kind, badge.label, badge.count))
    .join("")}</div>
    <p class="badge-how" data-badge-how hidden></p>
    ${nextUpHtml(row)}
    <p class="foot">Tap a badge to see how it is earned.</p>`;
}

/**
 * Where the player started and how far they have moved from it.
 *
 * The starting level is the organizer's hand-assigned seed (#9), and it is an
 * *input* rather than a measurement — so showing it alongside the current
 * rating is the only way the difference means anything. It is also what the
 * "Outgrew your seeding" badge is measured against.
 */
function seedLineHtml(row: Row): string {
  const sessions = runsOf(row.curve).length;
  const move = row.standing.rating - row.seed;
  const played = row.standing.setsPlayed;
  if (played === 0) {
    return `<p class="phead-stats">Starting level <strong>${String(row.seed)}</strong> ·
      no sets played yet, so nothing has moved it.</p>`;
  }
  return `<p class="phead-stats">Starting level <strong>${String(row.seed)}</strong> ·
    <span class="delta ${move >= 0 ? "up" : "down"}">${signed(move)}</span> since ·
    ${String(played)} ${played === 1 ? "set" : "sets"} across
    ${String(sessions)} ${sessions === 1 ? "session" : "sessions"}</p>`;
}

/**
 * The connection map's section.
 *
 * The caption says what "closest" means, because the map encodes it as
 * *relative* distance: without being told, a ring of near-equal mates reads
 * as "nobody is close to me" when it actually means the opposite — the pool is
 * well mixed, which is the balancer working.
 */
function mateMapHtml(row: Row): string {
  if (row.mates.length === 0) {
    return `<p class="empty">Nobody yet — this fills in from the first set played.</p>`;
  }
  const strongest = row.mates[0] as MateMapTie;
  const strongestWr = Math.round(strongest.winRate * 100);
  return `<div class="map-legend" aria-hidden="true">
      <span class="map-legend-item"><span class="map-dot win"></span>&gt;55% win</span>
      <span class="map-legend-item"><span class="map-dot even"></span>~50%</span>
      <span class="map-legend-item"><span class="map-dot loss"></span>&lt;45% win</span>
    </div>
    <div class="card map-card">
      <div class="map-host" data-mate-map></div>
      <div class="map-hud" data-mate-hud></div>
    </div>
    <p class="foot">Closer orbits mean you share a side more often — ${esc(
      strongest.name,
    )}, ${String(strongest.together)} of your ${String(row.curve.length)} sets (${String(strongestWr)}% win).
    Ring and colour show your win-rate together. Tap anyone for details, then again to open them.</p>`;
}

/**
 * The week chart's section.
 *
 * Attendance is spelled out in the caption rather than left to be counted off
 * the columns, because "11 of the last 14 weeks" is the sentence a player
 * actually wants and the chart only implies it.
 */
function weekChartHtml(row: Row): string {
  if (row.weeks.length === 0) {
    return `<p class="empty">The first week starts at the first set played.</p>`;
  }
  const { turnedUp, weeks } = attendanceOf(row.weeks);
  return `<div class="card week-card"><div class="week-host" data-week-chart></div></div>
    <p class="foot">One column per week, one block per set — solid for a set won, hatched for one
    lost. Turned up ${String(turnedUp)} of the last ${String(weeks)} ${weeks === 1 ? "week" : "weeks"}.
    Tap a week for that session.</p>`;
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
      ${seedLineHtml(row)}
      <div class="card chart-card"><div class="chart-host" data-chart></div></div>
      <h2>Who you play with</h2>
      ${mateMapHtml(row)}
      <h2>Week by week</h2>
      ${weekChartHtml(row)}
      <h2>Badges</h2>
      ${badgesHtml(row)}
      <h2>Session history</h2>
      ${historyHtml(row)}
      ${row.curve.length > 0 ? `<p class="foot">Tap a session for its sets, scores and who was on each side.</p>` : ""}
    </div>`;
}

export type ViewName = "pool" | "sessions" | "about";

const navHtml = (current: ViewName): string =>
  `<nav class="nav">${(
    [
      ["pool", "The pool"],
      ["sessions", "Sessions"],
      ["about", "How it works"],
    ] as Array<[ViewName, string]>
  )
    .map(
      ([name, label]) =>
        `<button class="nav-item${name === current ? " on" : ""}" data-view="${name}"${
          name === current ? ' aria-current="page"' : ""
        }>${label}</button>`,
    )
    .join("")}</nav>`;

const footHtml = (model: DashboardModel): string =>
  `<p class="foot">Updated ${timeOf(model.fetchedAt)}${
    model.source === "raw" ? " · cached, up to five minutes old" : ""
  }</p>
  <p class="foot host">Hosting a session? <a href="./">Open the organizer app →</a></p>`;

/**
 * The masthead band: the pool's own photograph, with the eyebrow and a line on
 * top of it.
 *
 * Shown on **the three tabs — the pool, sessions and how it works — and
 * nowhere else**. Those are the top level of the site, so the band is simply
 * what its masthead looks like, and it stays put as you move between them.
 *
 * A profile and a session page deliberately do not get it: they are reached by
 * tapping something, they open with a back button, and a two-hundred-pixel
 * photograph above content somebody navigated to on purpose is a wall rather
 * than a welcome. That split is why `shell` exists at all — it wraps the tabs,
 * and only the tabs.
 *
 * Served as `<img srcset>` rather than a CSS background on purpose: this is the
 * largest thing on the first screen, so it wants a real candidate set, a
 * `sizes` hint matching the 760px column, and `fetchpriority` — none of which a
 * background image can be given.
 *
 * **The alt text is where the organizer is named.** The visible band carries no
 * caption, so this is the only place the picture is described, and "Maria Sz.
 * centre with the ball" is what it actually shows.
 */
const heroSnowdriftSvg = (): string =>
  `<svg class="hero-snowdrift" viewBox="0 0 400 24" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0,0 L400,0 L400,9 Q375,18 350,8 Q325,17 300,7 Q275,19 250,9 Q225,16 200,8 Q175,18 150,7 Q125,17 100,9 Q75,18 50,8 Q25,16 0,10 Z" fill="rgba(255,255,255,0.88)"/>
    </svg>`;

const heroHtml = (season: Season = "normal"): string => {
  const christmas = season === "christmas";
  const narrow = christmas ? courtChristmasNarrow : courtNarrow;
  const wide = christmas ? courtChristmasWide : courtWide;
  const alt = christmas
    ? "Six of the pool on court in front of the net in Santa and elf outfits, Maria Sz. centre with the ball"
    : "Six of the pool on court in front of the net, Maria Sz. centre with the ball";
  const eyebrow = christmas ? "✦ Winter court · Kraków" : "Sunday volleyball · Kraków";
  return `<header class="hero">
      <img class="hero-img" alt="${alt}"
        src="${narrow}" srcset="${narrow} 800w, ${wide} 1600w"
        sizes="(max-width: 788px) 100vw, 760px"
        width="1600" height="500" fetchpriority="high" decoding="async" />
      <div class="hero-veil" aria-hidden="true"></div>
      ${christmas ? heroSnowdriftSvg() : ""}
      <div class="hero-copy">
        <div class="eyebrow">${eyebrow}</div>
        <p class="hero-line">Even sides, every Sunday.</p>
      </div>
    </header>`;
};

/**
 * The frame every tab shares: the band, the nav, the body, the footer.
 *
 * Only the three tabs go through here. A profile and a session page build
 * their own markup, which is what keeps the band off them without anyone
 * having to remember a flag.
 */
const shell = (current: ViewName, model: DashboardModel, body: string, season: Season = "normal"): string =>
  `${heroHtml(season)}${navHtml(current)}${body}${footHtml(model)}`;

export function ladderViewHtml(model: DashboardModel, season: Season = "normal"): string {
  return `<div class="pool">${shell(
    "pool",
    model,
    `<h1>The pool</h1>
      ${poolCountHtml(model)}
      ${liveHtml(model)}
      ${ladderHtml(model)}
      <p class="foot">Tap anyone for their rating curve, badges and session history.</p>`,
    season,
  )}</div>`;
}

/** Every session, newest first. Linked from a profile's history rows. */
export function sessionsViewHtml(model: DashboardModel, season: Season = "normal"): string {
  const teams = teamNames(season);
  const body =
    model.sessions.length === 0
      ? `<p class="empty">No sessions yet.</p>`
      : `<div class="session-list">${model.sessions
          .map((session) => {
            // The winning number is emphasised, so who took each set reads at
            // a glance without spelling out a team name five times over.
            const scores = session.sets
              .map((set) => {
                const a = set.winner === "a" ? `<b>${String(set.points[0])}</b>` : String(set.points[0]);
                const b = set.winner === "b" ? `<b>${String(set.points[1])}</b>` : String(set.points[1]);
                return `<span class="score" title="${teams[set.winner === "a" ? 0 : 1]} won">${a}<span class="dash">–</span>${b}</span>`;
              })
              .join("");
            return `<button class="session-card" data-session="${esc(session.id)}">
                <div class="session-top">
                  <span class="nm">${esc(session.label)}</span>
                  ${session.closed ? "" : `<span class="badge live-badge">in progress</span>`}
                </div>
                <div class="sub">${String(session.sets.length)} ${session.sets.length === 1 ? "set" : "sets"} ·
                  ${String(session.attendeeCount)} players ·
                  ${String(session.lineupCount)} ${session.lineupCount === 1 ? "lineup" : "lineups"}</div>
                <div class="scores">${scores}</div>
              </button>`;
          })
          .join("")}</div>`;

  return `<div class="pool">${shell("sessions", model, `<h1>Sessions</h1>${body}`, season)}</div>`;
}

const pct = (p: number): string => `${String(Math.round(p * 100))}%`;

/**
 * Who took the evening.
 *
 * Deliberately a strip rather than a poster: a session where four people won
 * three sets each has no story to tell, and a hero big enough to carry a sweep
 * would be writing a cheque most Sundays cannot cash.
 *
 * Marked out by scale and a surface, never by colour. **Gold is one of the two
 * sides of the court**, so a gold-medal treatment here would read as a team
 * name; colour in this app stays strictly semantic — green won, red lost.
 */
function bestPlayerHtml(summary: SessionSummary, closed: boolean): string {
  const best = summary.best;
  if (!best) return "";

  const band =
    best.starsAfter > best.starsBefore
      ? `<span class="band-move up">up a band</span>`
      : best.starsAfter < best.starsBefore
        ? `<span class="band-move down">down a band</span>`
        : "";

  // Naming whoever matched the win count is not a nicety: the tiebreak is the
  // rating move, and a reader who knows two people swept would otherwise read
  // the single name as the page getting it wrong.
  const tied = summary.tiedWithBest;
  const howMany =
    best.setsWon === best.setsPlayed ? `all ${String(best.setsPlayed)}` : String(best.setsWon);
  const names = listOf(tied.map((line) => esc(line.name)));
  // When a whole side sweeps, everyone on it moved by the same amount — same
  // sets, same side, same expected score — so the tiebreak never reaches the
  // rating at all and "gained less" would simply be untrue.
  const sameMove = tied.some((line) => line.delta === best.delta);
  const alsoHtml =
    tied.length === 0
      ? ""
      : sameMove
        ? `<p class="also-won">${names} also won ${howMany}, for the same move. Ties go to the
            bigger rating gain, and then to the name.</p>`
        : `<p class="also-won">${names} also won ${howMany}, and gained less
            (${listOf(tied.map((line) => signed(line.delta)))}) — ties go to the bigger rating
            move.</p>`;

  return `<div class="best" data-player="${esc(best.id)}" tabindex="0" role="button"
        aria-label="Open ${esc(best.name)}">
      <span class="avatar big" aria-hidden="true">${esc(initialsOf(best.name))}</span>
      <div class="best-who">
        <div class="best-label">${closed ? "Took the session" : "Ahead so far"}</div>
        <div class="nm">${esc(best.name)}</div>
        <div class="best-line">${
          best.setsWon === best.setsPlayed
            ? `Won all ${String(best.setsPlayed)}`
            : `Won ${String(best.setsWon)} of ${String(best.setsPlayed)}`
        } · ${starsHtml(best.starsAfter)} ${band}</div>
      </div>
      <div class="best-move">
        <div class="big-number delta ${best.delta >= 0 ? "up" : "down"}">${signed(best.delta)}</div>
        <div class="sub">${String(best.ratingBefore)} → ${String(best.ratingAfter)}</div>
      </div>
    </div>
    ${alsoHtml}`;
}

/**
 * Round a scale up to a readable end-stop, so the axis reads −90 rather than
 * −86 and the widest bar still fills its half of the track.
 */
const axisMax = (widest: number): number => Math.max(10, Math.ceil(widest / 10) * 10);

/**
 * What the evening moved, as one diverging bar chart.
 *
 * A signed change across a set of people is what a diverging bar is *for*: the
 * zero line does the sorting, so who gained and who gave back reads before a
 * single number is read. Sorted by the move rather than alphabetically, which
 * makes the chart's shape mean something — the biggest climb and the biggest
 * drop are always at the two ends.
 */
function movesHtml(summary: SessionSummary): string {
  if (summary.lines.length === 0) return "";
  const max = axisMax(summary.widestMove);

  const rows = summary.lines
    .map((line) => {
      const up = line.delta >= 0;
      // Half the track per side, so a bar's length is comparable across the
      // zero line rather than only within its own direction.
      const width = (Math.abs(line.delta) / max) * 50;
      return `<div class="move-row" data-player="${esc(line.id)}" tabindex="0" role="button"
            aria-label="Open ${esc(line.name)}">
          <div class="who">${esc(line.name)}</div>
          <div class="track"><div class="bar ${up ? "up" : "down"}"
            style="width: ${width.toFixed(1)}%"></div></div>
          <div class="amt delta ${up ? "up" : "down"}">${signed(line.delta)}</div>
        </div>`;
    })
    .join("");

  // The scale sits in the chart's middle column so it cannot drift out of
  // alignment with the bars when a column width is tuned.
  return `<div class="axis" aria-hidden="true"><div class="scale">
      <span>${signed(-max)}</span><span>0</span><span>${signed(max)}</span>
    </div></div>
    <div class="moves">${rows}</div>
    ${bandNoteHtml(summary)}`;
}

/** Band changes, spelled out rather than left to be spotted in the star column. */
function bandNoteHtml(summary: SessionSummary): string {
  const names = (lines: PlayerSessionLine[]): string =>
    lines.map((line) => esc(line.name)).join(", ");
  const parts: string[] = [];
  if (summary.bandUp.length > 0) {
    parts.push(`${names(summary.bandUp)} up a band`);
  }
  if (summary.bandDown.length > 0) {
    parts.push(`${names(summary.bandDown)} down one`);
  }
  if (parts.length === 0) {
    return `<p class="foot">Nobody changed band tonight. Tap anyone for their rating curve.</p>`;
  }
  return `<p class="foot">${parts.join(" · ")}. Tap anyone for their rating curve.</p>`;
}

/**
 * Badges the session awarded, grouped by the player who earned them.
 *
 * By player rather than by badge, because the question being answered is "did I
 * get anything tonight" — and the names are what a player scans for.
 */
function newBadgesHtml(summary: SessionSummary): string {
  if (!summary.anyNewBadges) return "";
  const rows = summary.lines
    .filter((line) => line.newBadges.length > 0)
    // Most badges first, then the bigger mover — which agrees with the chart
    // above, so two players on the same count are not in one order here and the
    // opposite order twenty pixels up the page.
    .sort(
      (a, b) =>
        b.newBadges.length - a.newBadges.length ||
        b.delta - a.delta ||
        a.name.localeCompare(b.name),
    )
    .map(
      (line) => `<div class="earned-row">
        <span class="earned-who" data-player="${esc(line.id)}" tabindex="0" role="button"
          aria-label="Open ${esc(line.name)}">${esc(line.name)}</span>
        ${line.newBadges
          .map((badge) => badgeChipHtml(badge.kind, badge.label, badge.count))
          .join("")}
      </div>`,
    )
    .join("");

  return `<h2>New badges tonight</h2>
    <div class="earned">${rows}</div>
    <p class="badge-how" data-badge-how hidden></p>
    <p class="foot">Badges are worked out from the record of sets, so nobody hands them out.
      Tap one to see how it is earned.</p>`;
}

/** One session, shown whole: every set, both rosters, and what it moved (#35). */
export function sessionViewHtml(session: SessionView, season: Season = "normal"): string {
  const teams = teamNames(season);
  const sideHtml = (
    players: SetPlayer[],
    team: string,
    sideClass: "side-a" | "side-b",
    short: boolean,
    won: boolean,
    expected: number,
  ): string =>
    `<div class="side ${sideClass}${won ? " won" : ""}">
      <div class="side-head">
        <span class="team">${team}</span>
        <span class="odds" title="Chance of winning, from the ratings before the set">${pct(expected)}</span>
        ${short ? `<span class="short">a player down</span>` : ""}
      </div>
      ${players
        .map(
          (player) =>
            `<div class="side-player"><span class="nm">${esc(player.name)}</span>
              <span class="delta ${player.delta >= 0 ? "up" : "down"}">${signed(player.delta)}</span></div>`,
        )
        .join("")}
    </div>`;

  const sets = session.sets
    .map((set, position) => {
      const newLineup = position === 0 || set.lineupSeq !== (session.sets[position - 1] as SetView).lineupSeq;
      const rebalanceNote =
        newLineup && position > 0
          ? `<div class="rebalance">Teams rebalanced — lineup ${String(set.lineupSeq)}</div>`
          : "";
      const winnerIndex = set.winner === "a" ? 0 : 1;
      const winnerOdds = set.expected[winnerIndex];
      // Every set so far has been close to a coin flip, so "against the odds"
      // only earns its place when the winner really was the outsider.
      const upset = winnerOdds < 0.5;
      return `${rebalanceNote}
        <div class="set">
          <div class="set-head">
            <span class="eyebrow">Set ${String(set.index + 1)}</span>
            <span class="set-score">${String(set.points[0])}<span class="dash">–</span>${String(set.points[1])}</span>
          </div>
          <div class="set-result">
            <strong>${teams[winnerIndex]} won</strong> ·
            ${pct(winnerOdds)} chance going in${upset ? " — the outsider" : ""}
          </div>
          <div class="sides">
            ${sideHtml(set.sides[0], teams[0], "side-a", set.shortHanded === "a", set.winner === "a", set.expected[0])}
            ${sideHtml(set.sides[1], teams[1], "side-b", set.shortHanded === "b", set.winner === "b", set.expected[1])}
          </div>
        </div>`;
    })
    .join("");

  const summary = session.summary;

  return `<div class="session-detail">
      <div class="detail-top">
        <button class="back" data-back>← Sessions</button>
        ${
          session.sets.length === 0
            ? ""
            : `<button class="share" type="button" data-share="${esc(session.shareSlug)}">Share</button>`
        }
      </div>
      <h1>${esc(session.label)}</h1>
      <p class="sub">${String(session.sets.length)} ${session.sets.length === 1 ? "set" : "sets"} ·
        ${String(session.attendeeCount)} players ·
        ${String(session.lineupCount)} ${session.lineupCount === 1 ? "lineup" : "lineups"}${
          session.closed ? "" : " · still being played"
        }</p>
      ${bestPlayerHtml(summary, session.closed)}
      ${
        summary.lines.length === 0
          ? ""
          : `<h2>${session.closed ? "What the evening moved" : "What it has moved so far"}</h2>
             ${movesHtml(summary)}`
      }
      ${newBadgesHtml(summary)}
      ${session.sets.length === 0 ? "" : `<h2>Set by set</h2>`}
      ${session.sets.length === 0 ? `<p class="empty">No sets recorded yet.</p>` : sets}
      <p class="foot">The numbers beside each name are what that set did to their rating. The
        percentage is each side's chance of winning before the set, worked out from the ratings
        as they stood then — so a side can be the favourite in one set and the outsider in the
        next.</p>
      ${
        session.lineupCount > 1
          ? `<p class="foot">${teams[0]} and ${teams[1]} are the two sides of the court, not fixed teams: after
              a rebalance they hold different people.</p>`
          : ""
      }
    </div>`;
}

/**
 * How the rating works, written for the people being rated.
 *
 * The argument worth making is not "here is the formula" — it is why rating
 * individuals from team results is defensible *here* when professional sports
 * mostly can't do it. That hangs on the shuffling, which makes this page the
 * one place the balancer's variety rule is explained as something other than
 * a fairness nicety.
 */
export function aboutViewHtml(model: DashboardModel, season: Season = "normal"): string {
  const body = `<h1>How the rating works</h1>

    <p class="lead">Every set you play moves one number. Win against people rated above you and it
      goes up a lot; lose to people rated below you and it drops. That number is what sorts the
      teams each week, so the sides start out as even as the record allows.</p>

    <h2>Why this is normally hard</h2>
    <p>Rating <em>individuals</em> from <em>team</em> results has a catch. If the same people
      always play together, there is no way to tell who is carrying whom — their results are
      identical, so the maths cannot separate them. Statisticians call it collinearity.</p>
    <p>That is why professional sports mostly don't use a personal Elo rating. A squad stays
      largely the same all season, so the same five or eleven names keep appearing together.
      The serious answers there are heavier machinery: <strong>Regularized Adjusted
      Plus-Minus</strong>, which uses ridge regression across every lineup combination to pull
      one player's contribution out of the noise, and <strong>TrueSkill</strong>, Microsoft's
      Elo descendant built for Xbox Live, which carries an uncertainty figure alongside each
      player's skill. Public basketball models like DARKO, EPM and the old FiveThirtyEight
      RAPTOR are in that family.</p>

    <h2>Why it works for us anyway</h2>
    <p>Online games can get away with a simple personal rating because matchmaking throws you in
      with different people every match. <strong>That is exactly our situation.</strong> The
      teams are redrawn every Sunday and again mid-session whenever one side runs away with it,
      so over a couple of months you will have played alongside and against nearly everyone in
      the pool.</p>
    <p>And the shuffling is not accidental. When several splits are equally balanced, the app
      deliberately picks the one that puts you with team-mates you have <em>not</em> had
      recently. That was built to keep the evenings varied — but it is also the thing that makes
      these numbers mean anything, because it is what breaks the collinearity. <strong>The
      reshuffling is not just fairer. It is what makes the rating possible.</strong></p>

    <h2>What actually happens after a set</h2>
    <ol class="steps">
      <li>Each side's ratings are averaged. A side playing a player short gets credit for it.</li>
      <li>That gives an expected result — say, your side "should" win this one 6 times in 10.</li>
      <li>The actual result is compared to the expectation. Beating a stronger side moves more
        than beating a weaker one; losing to a weaker side costs more.</li>
      <li>The <em>margin</em> counts. 25–23 barely moves anything; 25–10 moves roughly half as
        much again.</li>
      <li>Your first dozen sets move faster, because the starting number was somebody's estimate
        and the results should overrule it quickly.</li>
    </ol>
    <p>Your star band is just which stretch of the scale your number is in. It follows the number
      immediately — there is no delay and no grace period.</p>

    <h2>What it is not</h2>
    <ul class="plain">
      <li><strong>It is not a verdict on you.</strong> It is an estimate of how a side containing
        you tends to do, from a few hours of volleyball.</li>
      <li><strong>It is not precise yet.</strong> There are
        ${String(model.sessions.reduce((total, session) => total + session.sets.length, 0))} sets
        in the record. Ask again after a few months.</li>
      <li><strong>It does not measure uncertainty.</strong> Proper systems like TrueSkill track
        how sure they are about you; this one keeps a single number and just moves it faster
        while you are new.</li>
      <li><strong>It cannot see roles.</strong> A setter holding a side together and a hitter
        finishing points look identical to it.</li>
      <li><strong>Nothing happens on a week you miss.</strong> Your number only moves in sets you
        actually played.</li>
    </ul>
    <h2>The badges</h2>
    <p>All of them are worked out from the record of sets, so nobody hands them out and nobody
      can be given one. A badge invented next year will apply to sets you played last year.</p>
    ${badgeLegendHtml()}

    <h2>Who can see this page, and what it counts</h2>
    <p>This page is <strong>unlisted, not private</strong>. It is kept out of Google, and there
      are no links to it from anywhere, so you will not find it by searching for a team-mate's
      name. But anyone who has the link can open it, and the data behind it sits in a public
      file. Treat it as something the group can see rather than something only you can.</p>
    <p>It also <strong>counts visits</strong> — how many people open it, which days, and which
      pages get opened, including whose profile. That last one is why it is worth spelling out:
      the counter records that <em>a</em> profile was opened and whose, but never who did the
      opening. There is no cookie, no account, and nothing that follows you between visits or
      to any other site. Nobody — including whoever runs this — can see what you personally
      looked at.</p>
    <p>If you would rather not be counted, there is a switch:
      <button class="inline-link" type="button" data-toggle-counting>turn counting off in this
      browser</button>. It remembers, it is per-browser and per-device, and the same button
      turns it back on. Turning on <strong>Do Not Track</strong> or <strong>Global Privacy
      Control</strong> in your browser's privacy settings does the same thing everywhere at
      once.</p>
    <p>And if any of this bothers you, say so — it was added to find out whether the thing is
      used, not to watch anybody.</p>

    <p class="foot">Every number on this site is recomputed from the list of recorded sets each
      time the page loads — nothing is stored. So a mistyped score, once fixed, corrects the
      history as if it had never been wrong.</p>`;

  // `.prose` wraps the ARTICLE, not the page. It caps the measure at 62
  // characters, which is right for reading and wrong for the band — wrapping
  // the whole view would make the photograph narrower on this tab than on the
  // other two, and it would visibly jump as you moved between them.
  return `<div class="pool">${shell("about", model, `<div class="prose">${body}</div>`, season)}</div>`;
}

/**
 * Make badges explain themselves: hover on a mouse, tap on a phone.
 *
 * One shared slot beneath the row rather than a popover per chip. A popover
 * would overflow a narrow screen and need collision handling; a slot cannot,
 * and it reads the same on both. Hover previews without committing, tapping
 * pins so the text survives your finger leaving the screen, and tapping the
 * pinned badge again closes it.
 */
export function mountBadgeHelp(scope: HTMLElement): void {
  const slot = scope.querySelector("[data-badge-how]");
  if (!(slot instanceof HTMLElement)) return;
  const chips = [...scope.querySelectorAll<HTMLElement>(".badge[data-badge]")];
  let pinned: string | null = null;

  const paint = (kind: string | null): void => {
    if (kind === null) {
      slot.hidden = true;
      slot.textContent = "";
    } else {
      slot.hidden = false;
      slot.textContent = BADGE_HOW[kind as BadgeKind] ?? "";
    }
    for (const chip of chips) {
      const on = chip.dataset.badge === kind;
      chip.classList.toggle("on", on);
      chip.setAttribute("aria-expanded", String(chip.dataset.badge === pinned));
    }
  };

  for (const chip of chips) {
    const kind = chip.dataset.badge ?? null;
    chip.addEventListener("mouseenter", () => paint(kind));
    chip.addEventListener("focus", () => paint(kind));
    chip.addEventListener("mouseleave", () => paint(pinned));
    chip.addEventListener("blur", () => paint(pinned));
    chip.addEventListener("click", () => {
      pinned = pinned === kind ? null : kind;
      paint(pinned);
    });
  }
}

/** Every badge and how it is earned — so an empty profile still knows what
 *  there is to chase. Lives on the explainer page. */
function badgeLegendHtml(): string {
  const order: BadgeKind[] = [
    "clean-sweep",
    "longest-streak",
    "held-the-line",
    "demolition",
    "outgrew-seed",
    "well-travelled",
    "regular",
    "sets-played",
    "sessions-played",
    "day-one",
  ];
  const name: Record<BadgeKind, string> = {
    "clean-sweep": "Clean sweep",
    "longest-streak": "Longest streak",
    "held-the-line": "Held the line",
    demolition: "Demolition",
    "outgrew-seed": "Outgrew your seeding",
    "well-travelled": "Well travelled",
    regular: "Regular",
    "sets-played": "Sets played",
    "sessions-played": "Sessions",
    "day-one": "Day one",
  };
  return `<dl class="legend">${order
    .map(
      (kind) =>
        `<dt><span class="badge static">${BADGE_ICON[kind]} ${esc(name[kind])}</span></dt>
         <dd>${esc(BADGE_HOW[kind])}</dd>`,
    )
    .join("")}</dl>`;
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

/**
 * Draw the connection map and wire its figure plates.
 *
 * Ten labelled names do not fit a phone, so a narrow host shows six. The
 * breakpoint matches the rating chart's, and the frame turns portrait below it
 * because that is the shape of the space available.
 */
export function mountMateMap(host: HTMLElement, row: Row): void {
  if (row.mates.length === 0) return;
  const available = Math.max(240, Math.min(host.clientWidth || 340, 660));
  // Ten labelled names do not fit a phone, so a narrow card shows six.
  const count = Math.min(available < 420 ? 6 : MATES_SHOWN, row.mates.length);
  const { width, height } = mateMapFrame(count, available);
  const winsPlayed = row.curve.filter((point) => point.won).length;
  const { svg, shown } = renderMateMap(
    row.mates,
    { name: row.name, setsPlayed: row.curve.length, winsPlayed },
    { width, height, count },
  );
  host.innerHTML = svg;

  const svgEl = host.querySelector("svg");
  if (!svgEl) return;
  const plates = svgEl.querySelectorAll("[data-detail]");
  const links = svgEl.querySelectorAll("[data-link]");
  const nodes = svgEl.querySelectorAll("[data-mate]");
  const hud = host.parentElement?.querySelector<HTMLElement>("[data-mate-hud]") ?? null;
  const overallWr = row.curve.length > 0 ? winsPlayed / row.curve.length : 0;

  const renderHud = (index: number | null): void => {
    if (!hud) return;
    const mate = index === null ? null : (shown[index] ?? null);
    if (!mate) {
      const mostFreq = shown[0] as MateMapTie;
      const bestWin = [...shown].sort((a, b) => b.winRate - a.winRate || b.together - a.together)[0] as MateMapTie;
      const bestLosses = Math.max(0, bestWin.together - bestWin.won);
      const bestTier = winTierOf(bestWin.winRate);
      hud.innerHTML = `<div class="map-hud-main">
          <span><strong>Most frequent:</strong> ${esc(mostFreq.name)}
            <span class="map-hud-stat">(${String(mostFreq.together)}/${String(row.curve.length)} · ${String(Math.round(mostFreq.share * 100))}%)</span></span>
          <span>·</span>
          <span><strong>Best win-rate:</strong> ${esc(bestWin.name)}
            <span class="map-hud-stat tier-${bestTier}">(${String(bestWin.won)}W–${String(bestLosses)}L · ${String(Math.round(bestWin.winRate * 100))}%)</span></span>
        </div>
        <span class="map-hud-hint">Hover or tap a teammate</span>`;
      return;
    }
    const losses = Math.max(0, mate.together - mate.won);
    const sharePct = Math.round(mate.share * 100);
    const wrPct = Math.round(mate.winRate * 100);
    const tier = winTierOf(mate.winRate);
    const lift = Math.round((mate.winRate - overallWr) * 100);
    const liftText = lift > 0 ? `+${String(lift)}% vs avg` : lift < 0 ? `${String(lift)}% vs avg` : "at your avg";
    const liftTier = lift > 0 ? "tier-win" : lift < 0 ? "tier-loss" : "";
    hud.innerHTML = `<div class="map-hud-main">
        <strong>${esc(mate.name)}</strong>
        <span class="map-hud-stat">${String(mate.together)}/${String(row.curve.length)} sets (${String(sharePct)}%)</span>
        <span>·</span>
        <span class="map-hud-stat tier-${tier}">${String(mate.won)}W–${String(losses)}L (${String(wrPct)}% win)</span>
        <span class="map-hud-lift ${liftTier}">${liftText}</span>
      </div>
      <span class="map-hud-hint">${mate.openable ? "Click or tap again to open →" : "Past player"}</span>`;
  };

  renderHud(null);

  /** Only one plate is ever open. */
  let open: number | null = null;
  const show = (index: number | null): void => {
    if (open === index) return;
    open = index;
    svgEl.classList.toggle("has-focus", index !== null);
    plates.forEach((plate) => {
      const on = Number((plate as SVGElement).dataset.detail) === index;
      plate.classList.toggle("on", on);
    });
    links.forEach((link) => {
      const on = Number((link as SVGElement).dataset.link) === index;
      link.classList.toggle("lit", on);
    });
    nodes.forEach((node) => {
      const on = Number((node as SVGElement).dataset.mate) === index;
      node.classList.toggle("lit", on);
    });
    renderHud(index);
  };

  nodes.forEach((node) => {
    const index = Number((node as SVGElement).dataset.mate);
    node.addEventListener("pointerenter", (event) => {
      if ((event as PointerEvent).pointerType !== "mouse") return;
      show(index);
    });
    node.addEventListener("pointerleave", (event) => {
      if ((event as PointerEvent).pointerType !== "mouse") return;
      show(null);
    });
    node.addEventListener("focus", () => show(index));
    node.addEventListener("blur", () => show(null));
  });

  /*
   * A node both reveals its figures and opens its mate's profile, and on a
   * touch screen those cannot both happen on one tap.
   *
   * With a mouse there is no conflict: hovering reveals, clicking opens. The
   * keyboard matches it — focus reveals, Enter opens. Touch has no hover, so
   * the first tap stands in for one: it reveals the figures and arms the node,
   * and a second tap on the same node opens the profile. Tapping anywhere else
   * disarms, so a stray tap never navigates.
   *
   * The blocker sits on the SVG in the CAPTURE phase on purpose. Navigation
   * itself is wired by the page's shared opener, from the `data-player`
   * attribute, and that listener lives on the node. Capturing on an ancestor
   * runs before anything on the target whatever order the two were registered
   * in — a bubble-phase listener here would depend on `mountMateMap` happening
   * to run before `wireOpeners`, which is true today and is not a thing to
   * build on.
   */
  let touching = false;
  let armed: Element | null = null;
  svgEl.addEventListener(
    "pointerdown",
    (event) => {
      touching = (event as PointerEvent).pointerType !== "mouse";
    },
    true,
  );
  svgEl.addEventListener(
    "click",
    (event) => {
      const node = (event.target as Element).closest?.("[data-mate]") ?? null;
      if (node === null) {
        armed = null;
        show(null);
        return;
      }
      if (!touching || armed === node) return; // let the opener have it
      armed = node;
      show(Number((node as SVGElement).dataset.mate));
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );
}

/** Draw the week chart and wire its tooltip. */
export function mountWeekChart(host: HTMLElement, row: Row): void {
  if (row.weeks.length === 0) return;
  const width = Math.max(260, Math.min(host.clientWidth || 320, 860));
  const { svg, at } = renderWeekChart(row.weeks, { width, height: 120 });
  host.innerHTML = `${svg}<div class="tip" hidden></div>`;

  const svgEl = host.querySelector("svg");
  const tip = host.querySelector(".tip");
  if (!svgEl || !(tip instanceof HTMLElement)) return;

  const show = (index: number): void => {
    const week = row.weeks[index];
    if (!week) return;
    tip.textContent = weekLabel(week);
    tip.hidden = false;
    const { x, y } = at(index);
    const left = Math.max(2, Math.min(x - tip.offsetWidth / 2, host.clientWidth - tip.offsetWidth - 2));
    tip.style.left = `${String(left)}px`;
    tip.style.top = `${String(Math.max(0, y - tip.offsetHeight - 10))}px`;
  };
  const hide = (): void => {
    tip.hidden = true;
  };

  svgEl.querySelectorAll(".week-hit").forEach((hit) => {
    const index = Number((hit as SVGElement).dataset.week);
    hit.addEventListener("mouseenter", () => show(index));
    hit.addEventListener("focus", () => show(index));
    hit.addEventListener("blur", hide);
    hit.addEventListener("touchstart", () => show(index), { passive: true });
  });
  svgEl.addEventListener("mouseleave", hide);
  svgEl.addEventListener("touchend", () => setTimeout(hide, 2000), { passive: true });
}

/**
 * The link to hand out for a session.
 *
 * Deliberately **not** the URL the reader is looking at. A chat client fetches
 * a shared link and reads `<head>` without running any JavaScript, and this app
 * renders every session from one shell — so `?session=…` previews as the site's
 * front page with no picture. `scripts/buildShare.ts` writes a real page per
 * session, and this is its address.
 *
 * `base` comes from Vite, so this is correct on GitHub Pages' `/teambalance/`
 * and at a domain root without a second place to keep that in step.
 */
export const shareUrlFor = (slug: string, origin: string, base: string): string =>
  `${origin}${base.endsWith("/") ? base : `${base}/`}s/${slug}.html`;

/**
 * Wire the share button: the system share sheet on a phone, the clipboard
 * everywhere else.
 *
 * `navigator.share` is what a player actually wants — it opens Telegram with
 * the link already in it. It only exists in a secure context and on a gesture,
 * and it rejects when the sheet is dismissed, so a cancelled share must not
 * look like a failure.
 */
export function mountShare(
  scope: ParentNode,
  url: (slug: string) => string,
  nav: Pick<Navigator, "share" | "clipboard"> = navigator,
): void {
  const button = scope.querySelector<HTMLElement>("[data-share]");
  const slug = button?.dataset.share;
  if (!button || slug === undefined) return;

  const say = (message: string): void => {
    button.textContent = message;
    setTimeout(() => (button.textContent = "Share"), 2000);
  };

  button.addEventListener("click", () => {
    const link = url(slug);
    if (typeof nav.share === "function") {
      nav.share({ url: link }).catch(() => {
        // Dismissing the sheet rejects. That is not an error, and the fallback
        // would be worse than silence — a clipboard write nobody asked for.
      });
      return;
    }
    nav.clipboard
      ?.writeText(link)
      .then(() => say("Link copied"))
      .catch(() => say("Press and hold to copy"));
  });
}

/** Where a tap on an opener wants to go. */
export interface OpenTarget {
  playerId?: string;
  sessionId?: string;
  view?: ViewName;
}

/**
 * Wire everything that is "tap to open": ladder rows, session cards, and the
 * nodes and columns of the profile's two charts.
 *
 * Lives here rather than in the entry module so it can be tested against real
 * mounted markup. The charts are **SVG built after the page's HTML**, and SVG
 * elements are not `HTMLElement` — so the question of whether the opener
 * reaches them at all is exactly the kind of thing that looks fine, ships
 * broken, and is invisible to a test that only counts attributes.
 *
 * Call it after the charts are mounted; anything not in the DOM yet is missed.
 */
export function wireOpeners(scope: ParentNode, open: (target: OpenTarget) => void): void {
  scope.querySelectorAll<SVGElement | HTMLElement>("[data-player], [data-session], [data-view]").forEach((element) => {
    const fire = (): void => {
      const { player, session, view } = element.dataset;
      if (player !== undefined) open({ playerId: player });
      else if (session !== undefined) open({ sessionId: session });
      else if (view !== undefined) open({ view: view as ViewName });
    };
    element.addEventListener("click", fire);
    if (element.tagName !== "BUTTON") {
      element.addEventListener("keydown", (event) => {
        const key = (event as KeyboardEvent).key;
        if (key !== "Enter" && key !== " ") return;
        event.preventDefault();
        fire();
      });
    }
  });
}

export type { Row };
