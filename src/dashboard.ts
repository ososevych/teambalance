import { loadPublicDb, PublicReadError } from "./storage/publicRead.js";
import {
  buildModel,
  ladderViewHtml,
  mountChart,
  profileHtml,
  type DashboardModel,
  type Row,
} from "./ui/dashboard.js";

/**
 * The public dashboard's entry point (#33).
 *
 * A separate entry from `main.ts`, not a mode of it: the organizer's app boots
 * straight into a token screen, and this page must never ask for a credential.
 * Keeping it a separate bundle means no token-handling code is shipped here at
 * all — same origin, so not a hard sandbox, but nothing in this bundle reaches
 * for the PAT.
 */

const root = document.getElementById("dashboard");
if (!root) throw new Error("missing #dashboard");

interface View {
  model: DashboardModel | null;
  playerId: string | null;
}

const view: View = { model: null, playerId: null };

const playerFromUrl = (): string | null => new URLSearchParams(location.search).get("player");

function setUrl(playerId: string | null): void {
  const params = new URLSearchParams(location.search);
  if (playerId === null) params.delete("player");
  else params.set("player", playerId);
  const query = params.toString();
  history.pushState({ playerId }, "", query.length > 0 ? `?${query}` : location.pathname);
}

function renderMessage(title: string, detail: string, retry: boolean): void {
  root!.innerHTML = `<div class="pool"><header class="masthead"><div>
      <div class="eyebrow">Sunday volleyball · Kraków</div><h1>${title}</h1></div></header>
      <p class="notice">${detail}</p>
      ${retry ? `<button class="cta" data-retry>Try again</button>` : ""}</div>`;
  root!.querySelector("[data-retry]")?.addEventListener("click", () => void boot());
}

function render(): void {
  const model = view.model;
  if (!model) return;

  const row: Row | undefined =
    view.playerId === null ? undefined : model.rows.find((candidate) => candidate.id === view.playerId);

  if (!row) {
    root!.innerHTML = ladderViewHtml(model);
    root!.querySelectorAll<HTMLElement>(".row").forEach((element) => {
      const open = (): void => {
        view.playerId = element.dataset.player ?? null;
        setUrl(view.playerId);
        render();
        window.scrollTo({ top: 0 });
      };
      element.addEventListener("click", open);
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
    return;
  }

  root!.innerHTML = profileHtml(row);
  root!.querySelector("[data-back]")?.addEventListener("click", () => {
    view.playerId = null;
    setUrl(null);
    render();
  });
  const host = root!.querySelector("[data-chart]");
  if (host instanceof HTMLElement) mountChart(host, row);
}

async function boot(): Promise<void> {
  root!.innerHTML = `<div class="pool"><p class="notice">Loading the standings…</p></div>`;
  try {
    const loaded = await loadPublicDb();
    view.model = buildModel(loaded);
    view.playerId = playerFromUrl();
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
  view.playerId = playerFromUrl();
  render();
});

let resizeTimer: number | undefined;
addEventListener("resize", () => {
  // Only the chart depends on width, and it is re-measured on render.
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (view.playerId !== null) render();
  }, 120);
});

void boot();
