/**
 * Seasonal theme resolution and Polar Night holiday atmosphere.
 *
 * The Christmas theme runs automatically from December 15 through January 15
 * (inclusive), and can also be previewed any time of year with
 * `?theme=christmas` or `?theme=normal`.
 *
 * Read-only and storage-free: this module is imported by the public dashboard
 * bundle, which is tested to never touch `localStorage` (#10, #33).
 */

export type Season = "normal" | "christmas";

/** True from December 15 through January 15 (inclusive), in local time. */
export function isChristmasSeason(date: Date = new Date()): boolean {
  const month = date.getMonth(); // 0 = Jan, 11 = Dec
  const day = date.getDate();
  return (month === 11 && day >= 15) || (month === 0 && day <= 15);
}

/**
 * Resolve the active season from an optional query string override
 * (`?theme=christmas` or `?theme=normal`) or the calendar date.
 */
export function resolveSeason(
  search: string = typeof location !== "undefined" ? location.search : "",
  date: Date = new Date(),
): Season {
  const asked = new URLSearchParams(search).get("theme");
  if (asked === "christmas" || asked === "normal") return asked;
  return isChristmasSeason(date) ? "christmas" : "normal";
}

/** Court-side labels for the active season. */
export function teamNames(season: Season): readonly [string, string] {
  return season === "christmas" ? (["Santas", "Elves"] as const) : (["Gold", "Navy"] as const);
}

/** Reflect the active season on `<html>` so stylesheets can apply seasonal tokens. */
export function applySeason(season: Season): void {
  if (season === "christmas") {
    document.documentElement.dataset.season = "christmas";
  } else {
    delete document.documentElement.dataset.season;
  }
}

function polarSideSvg(side: "left" | "right"): string {
  const flip = side === "right" ? 'transform="scale(-1,1) translate(-120,0)"' : "";
  const x1 = side === "left" ? 42 : 78;
  const x2 = side === "left" ? 76 : 44;
  return `<svg viewBox="0 0 120 720" preserveAspectRatio="xMidYMax slice" class="xmas-decor-svg">
    <line x1="${String(x1)}" y1="0" x2="${String(x1)}" y2="120" stroke="var(--line)" stroke-width="1"/>
    <polygon points="${String(x1)},112 ${String(x1 + 3)},121 ${String(x1 + 12)},121 ${String(x1 + 5)},126 ${String(x1 + 8)},135 ${String(x1)},130 ${String(x1 - 8)},135 ${String(x1 - 5)},126 ${String(x1 - 12)},121 ${String(x1 - 3)},121" fill="#f5c34d" class="xmas-star xmas-star-a"/>
    <line x1="${String(x2)}" y1="0" x2="${String(x2)}" y2="75" stroke="var(--line)" stroke-width="1"/>
    <polygon points="${String(x2)},69 ${String(x2 + 2)},75 ${String(x2 + 8)},75 ${String(x2 + 3)},79 ${String(x2 + 5)},85 ${String(x2)},81 ${String(x2 - 5)},85 ${String(x2 - 3)},79 ${String(x2 - 8)},75 ${String(x2 - 2)},75" fill="#6cb8f5" class="xmas-star xmas-star-b"/>
    <g ${flip} opacity="0.22">
      <polygon points="10,720 42,605 74,720" fill="var(--accent)"/>
      <polygon points="24,662 42,605 60,662" fill="#ffffff" opacity="0.5"/>
      <polygon points="56,720 82,645 108,720" fill="var(--accent)" opacity="0.7"/>
    </g>
  </svg>`;
}

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

/**
 * Mount the Polar Night side decorations (hanging stars, snowy evergreens,
 * layered side-margin snowfall) and an accessible Pause/Play toggle.
 *
 * Idempotent: safe to call once at boot on the dashboard page.
 */
export function mountChristmasBackdrop(season: Season): void {
  if (season !== "christmas") return;
  if (document.querySelector(".xmas-backdrop")) return;

  const backdrop = document.createElement("div");
  backdrop.className = "xmas-backdrop";
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.innerHTML = `
    <canvas class="xmas-snow"></canvas>
    <div class="xmas-decor xmas-decor-left">${polarSideSvg("left")}</div>
    <div class="xmas-decor xmas-decor-right">${polarSideSvg("right")}</div>
  `;
  document.body.prepend(backdrop);

  let paused =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "xmas-snow-toggle";
  const syncToggle = (): void => {
    document.documentElement.classList.toggle("xmas-paused", paused);
    toggle.textContent = paused ? "Play snow" : "Pause snow";
  };
  syncToggle();
  toggle.addEventListener("click", () => {
    paused = !paused;
    syncToggle();
  });
  document.body.append(toggle);

  const canvas = backdrop.querySelector<HTMLCanvasElement>(".xmas-snow");
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;

  const FLAKE_COUNT = 64;
  let flakes: Flake[] = [];
  let width = 0;
  let height = 0;

  const spawn = (randomY: boolean): Flake => {
    // Keep snowfall in the left/right margins outside the 760px content column
    // on desktop; on narrow screens keep flakes near the outer edges.
    const colHalf = Math.min(390, width * 0.42);
    const margin = Math.max(24, (width - colHalf * 2) / 2);
    const onLeft = Math.random() < 0.5;
    const x =
      margin > 36
        ? onLeft
          ? Math.random() * margin
          : width - Math.random() * margin
        : onLeft
          ? Math.random() * 28
          : width - Math.random() * 28;
    return {
      x,
      y: randomY ? Math.random() * height : -10,
      r: 1.3 + Math.random() * 4.0,
      vy: 0.35 + Math.random() * 0.85,
      vx: (Math.random() - 0.5) * 0.4,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.28 + Math.random() * 0.55,
    };
  };

  const resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flakes = Array.from({ length: FLAKE_COUNT }, () => spawn(true));
  };

  const draw = (step: boolean): void => {
    ctx.clearRect(0, 0, width, height);
    const snowColor =
      getComputedStyle(document.documentElement).getPropertyValue("--xmas-snow").trim() || "#ffffff";
    ctx.fillStyle = snowColor;
    for (const flake of flakes) {
      if (step && !paused) {
        flake.y += flake.vy;
        flake.phase += 0.015;
        flake.x += flake.vx + Math.sin(flake.phase) * 0.28;
        if (flake.y > height + 10) Object.assign(flake, spawn(false));
      }
      ctx.globalAlpha = flake.alpha;
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  resize();
  draw(false);

  let resizeTimer: number | undefined;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resize();
      draw(false);
    }, 150);
  });

  const tick = (): void => {
    if (!paused) draw(true);
    window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}
