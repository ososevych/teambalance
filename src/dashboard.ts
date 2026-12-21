import { armTracker, track } from "./analytics/track.js";
import type { Page } from "./analytics/page.js";
import { loadPublicDb, PublicReadError } from "./storage/publicRead.js";
import {
  aboutViewHtml,
  buildModel,
  ladderViewHtml,
  mountBadgeHelp,
  mountChart,
  mountMateMap,
  mountShare,
  mountWeekChart,
  profileHtml,
  sessionsViewHtml,
  sessionViewHtml,
  shareUrlFor,
  wireOpeners,
  type DashboardModel,
  type Row,
  type ViewName,
} from "./ui/dashboard.js";
import { applySeason, mountChristmasBackdrop, resolveSeason } from "./ui/season.js";

/**
 * The public dashboard's entry point (#33).
 *
 * A separate entry from `main.ts`, not a mode of it: the organizer's app boots
 * straight into a token screen, and this page must never ask for a credential.
 * Keeping it a separate bundle means no token-handling code is shipped here at
 * all — same origin, so not a hard sandbox, but nothing in this bundle reaches
 * for the PAT.
 *
 * Routing is entirely in the query string, so every view is a shareable link
 * and the back button works: `?view=sessions`, `?player=<id>`, `?session=<id>`.
 */

const root = document.getElementById("dashboard");
if (!root) throw new Error("missing #dashboard");

interface Route {
  view: ViewName;
  playerId: string | null;
  sessionId: string | null;
}

const VIEWS: ViewName[] = ["pool", "sessions", "about"];

/**
 * The session a per-session share page is pinned to.
 *
 * `scripts/buildShare.ts` emits `s/<date>.html` for every session so that a
 * link shared in a chat previews as that session — chat clients read `<head>`
 * and never run this script. Those pages have no query string, so the session
 * they are about is stated in a meta tag instead.
 *
 * The query string still wins, so a shared page can be navigated away from
 * normally once it is open.
 */
const pinnedSessionId = (): string | null =>
  document.querySelector<HTMLMetaElement>('meta[name="session-id"]')?.content || null;

function routeFromUrl(): Route {
  const params = new URLSearchParams(location.search);
  const asked = params.get("view");
  const explicit = params.has("view") || params.has("player") || params.has("session");
  return {
    view: VIEWS.includes(asked as ViewName) ? (asked as ViewName) : "pool",
    playerId: params.get("player"),
    sessionId: params.get("session") ?? (explicit ? null : pinnedSessionId()),
  };
}

const season = resolveSeason();
applySeason(season);
mountChristmasBackdrop(season);

function pushRoute(route: Route): void {
  const params = new URLSearchParams();
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme === "christmas" || theme === "normal") params.set("theme", theme);
  if (route.playerId !== null) params.set("player", route.playerId);
  else if (route.sessionId !== null) params.set("session", route.sessionId);
  else if (route.view !== "pool") params.set("view", route.view);
  const query = params.toString();
  history.pushState(null, "", query.length > 0 ? `?${query}` : location.pathname);
}

let model: DashboardModel | null = null;
let route: Route = { view: "pool", playerId: null, sessionId: null };

const go = (next: Partial<Route>): void => {
  route = { view: "pool", playerId: null, sessionId: null, ...next };
  pushRoute(route);
  render();
  window.scrollTo({ top: 0 });
};

function renderMessage(title: string, detail: string, retry: boolean): void {
  root!.innerHTML = `<div class="pool"><header class="masthead">
      <div class="eyebrow">Sunday volleyball · Kraków</div></header>
      <h1>${title}</h1>
      <p class="notice">${detail}</p>
      ${retry ? `<button class="cta" data-retry>Try again</button>` : ""}
      <p class="foot host">Hosting a session? <a href="./">Open the organizer app →</a></p></div>`;
  root!.querySelector("[data-retry]")?.addEventListener("click", () => void boot());
}

function render(): void {
  if (!model) return;

  const player: Row | undefined =
    route.playerId === null ? undefined : model.rows.find((row) => row.id === route.playerId);
  const session = route.sessionId === null ? undefined : model.sessions.find((s) => s.id === route.sessionId);

  // Counted from what was actually rendered, not from what the URL asked for:
  // a stale link to a departed player falls through to the pool below, and
  // recording it as a profile view would invent a visit to a page nobody saw.
  const counted: Page = player
    ? { kind: "player", id: player.id, name: player.name }
    : session
      ? { kind: "session", slug: session.shareSlug, label: session.label }
      : route.view === "sessions"
        ? { kind: "sessions" }
        : route.view === "about"
          ? { kind: "about" }
          : { kind: "pool" };

  if (player) {
    root!.innerHTML = profileHtml(player);
    const host = root!.querySelector("[data-chart]");
    if (host instanceof HTMLElement) mountChart(host, player);
    const mapHost = root!.querySelector("[data-mate-map]");
    if (mapHost instanceof HTMLElement) mountMateMap(mapHost, player);
    const weekHost = root!.querySelector("[data-week-chart]");
    if (weekHost instanceof HTMLElement) mountWeekChart(weekHost, player);
    mountBadgeHelp(root!);
    root!.querySelector("[data-back]")?.addEventListener("click", () => go({}));
  } else if (session) {
    root!.innerHTML = sessionViewHtml(session, season);
    // The session page awards badges too, so its chips explain themselves the
    // same way a profile's do.
    mountBadgeHelp(root!);
    mountShare(root!, (slug) => shareUrlFor(slug, location.origin, import.meta.env.BASE_URL));
    root!.querySelector("[data-back]")?.addEventListener("click", () => go({ view: "sessions" }));
  } else if (route.view === "sessions") {
    root!.innerHTML = sessionsViewHtml(model, season);
  } else if (route.view === "about") {
    root!.innerHTML = aboutViewHtml(model, season);
    mountCountingToggle(root!);
  } else {
    root!.innerHTML = ladderViewHtml(model, season);
  }

  // After the charts are mounted: their nodes are openers too.
  wireOpeners(root!, go);

  track(counted);
}

async function boot(): Promise<void> {
  root!.innerHTML = `<div class="pool"><p class="notice">Loading the standings…</p></div>`;
  try {
    const loaded = await loadPublicDb();
    model = buildModel(loaded);
    route = routeFromUrl();
    render();
  } catch (error) {
    renderMessage(
      "Can't load the standings",
      error instanceof PublicReadError
        ? error.message
        : "Something went wrong reading the data. Check the connection and try again.",
      true,
    );
    // Counted too, so an afternoon when GitHub was unreachable reads as
    // failures rather than as nobody bothering to look.
    track({ kind: "error" });
  }
}

addEventListener("popstate", () => {
  route = routeFromUrl();
  render();
});

let resizeTimer: number | undefined;
addEventListener("resize", () => {
  // Only the chart depends on width, and it is re-measured on render.
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (route.playerId !== null) render();
  }, 120);
});

/**
 * The opt-out button on the explainer page.
 *
 * GoatCounter's own script watches for `#toggle-goatcounter` at load, flips a
 * flag in the visitor's browser and says which way it went. So this only has
 * to set the fragment and reload — **deliberately**: the remembering happens
 * in the vendor's script, which is what keeps this bundle free of the browser
 * storage it is tested never to touch (#10, #33).
 *
 * Reload rather than just setting the hash, because the script reads it once,
 * at load. A same-document hash change would do nothing at all.
 */
function mountCountingToggle(scope: ParentNode): void {
  scope.querySelector("[data-toggle-counting]")?.addEventListener("click", () => {
    location.hash = "toggle-goatcounter";
    location.reload();
  });
}

armTracker();
void boot();
