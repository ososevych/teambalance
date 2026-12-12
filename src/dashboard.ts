import { loadPublicDb, PublicReadError } from "./storage/publicRead.js";
import {
  aboutViewHtml,
  buildModel,
  ladderViewHtml,
  mountBadgeHelp,
  mountChart,
  mountMateMap,
  mountWeekChart,
  profileHtml,
  sessionsViewHtml,
  sessionViewHtml,
  type DashboardModel,
  type Row,
  type ViewName,
} from "./ui/dashboard.js";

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

function routeFromUrl(): Route {
  const params = new URLSearchParams(location.search);
  const asked = params.get("view");
  return {
    view: VIEWS.includes(asked as ViewName) ? (asked as ViewName) : "pool",
    playerId: params.get("player"),
    sessionId: params.get("session"),
  };
}

function pushRoute(route: Route): void {
  const params = new URLSearchParams();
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

/** Rows and session cards are both "tap to open", by click or keyboard. */
function wireOpeners(scope: HTMLElement): void {
  scope.querySelectorAll<HTMLElement>("[data-player], [data-session], [data-view]").forEach((element) => {
    const open = (): void => {
      const { player, session, view } = element.dataset;
      if (player !== undefined) go({ playerId: player });
      else if (session !== undefined) go({ sessionId: session });
      else if (view !== undefined) go({ view: view as ViewName });
    };
    element.addEventListener("click", open);
    if (element.tagName !== "BUTTON") {
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    }
  });
}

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
    root!.innerHTML = sessionViewHtml(session);
    root!.querySelector("[data-back]")?.addEventListener("click", () => go({ view: "sessions" }));
  } else if (route.view === "sessions") {
    root!.innerHTML = sessionsViewHtml(model);
  } else if (route.view === "about") {
    root!.innerHTML = aboutViewHtml(model);
  } else {
    root!.innerHTML = ladderViewHtml(model);
  }

  wireOpeners(root!);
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

void boot();
