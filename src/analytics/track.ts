import { pageViewOf, type Page, type PageView } from "./page.js";

/**
 * Sending a page view to GoatCounter.
 *
 * GoatCounter was picked because it sets **no cookie** and keeps no visitor
 * identity — uniqueness comes from a hash that is rotated daily and thrown
 * away — so this needs no consent banner and there is no profile of anybody to
 * leak. The cost is that "how often does the same person come back" is not a
 * question it can answer, only "how many distinct people turned up that day".
 *
 * ## Why this is more than one line
 *
 * The dashboard is a single page that renders five different views from the
 * query string. The counter's own snippet records one view at load and nothing
 * afterwards, so left alone it would report that everyone looks at the pool
 * and nobody ever opens a profile. `no_onload` turns the automatic count off in
 * `dashboard.html`, and every rendered view is sent from here instead.
 *
 * That means the count can be asked for before the counter's script — loaded
 * `async` from a CDN — has arrived, so views are queued until it has.
 *
 * ## What is NOT here
 *
 * **No `localStorage`, and that is enforced** by a test over every module the
 * dashboard pulls in. The rule exists for the credential boundary (#10, #33):
 * this bundle must contain no code that reads browser storage, so that it
 * cannot reach the organizer's token even by accident. An opt-out switch would
 * need to remember a choice, so the browser's own Do Not Track signal is
 * honoured instead — nothing to store, and it is a setting a player already
 * has.
 */

interface GoatCounter {
  count?: (vars: { path: string; title: string; event?: boolean }) => void;
}

/** Only the bits of `window` this needs, so a test can hand over a fake. */
export interface TrackerWindow {
  goatcounter?: GoatCounter;
  navigator?: { doNotTrack?: string | null; globalPrivacyControl?: boolean };
  document?: Pick<Document, "querySelector">;
}

/**
 * Whether the visitor has asked not to be counted.
 *
 * Two signals, because neither is universal: `doNotTrack` is the old one and
 * still set by Firefox, `globalPrivacyControl` is the one that replaced it and
 * is set by Brave, DuckDuckGo and Firefox's strict mode. Honouring both costs
 * nothing and is the only opt-out available without storing a choice.
 */
export const optedOut = (win: TrackerWindow): boolean =>
  win.navigator?.doNotTrack === "1" || win.navigator?.globalPrivacyControl === true;

/** Views asked for before the counter's script finished loading. */
const queued: PageView[] = [];

/** Hand everything queued to the counter, if it is there yet. */
function drain(win: TrackerWindow): void {
  const count = win.goatcounter?.count;
  if (typeof count !== "function") return;
  // Spliced out before sending, so a throwing counter cannot put the page into
  // a loop re-sending the same view.
  for (const view of queued.splice(0, queued.length)) {
    count({ path: view.path, title: view.title, event: false });
  }
}

/**
 * Record one rendered view.
 *
 * Safe to call when the counter is missing entirely — the site code has not
 * been filled in, the CDN is blocked, an ad blocker ate it. The view queues and
 * nothing else happens. **Analytics must never be able to break the page**,
 * which is the whole reason this is a queue and not a direct call.
 */
export function track(page: Page, win: TrackerWindow = window): void {
  if (optedOut(win)) return;
  queued.push(pageViewOf(page));
  // Bounded, so a page open for an afternoon behind a blocker cannot grow this
  // without limit.
  if (queued.length > 20) queued.splice(0, queued.length - 20);
  drain(win);
}

/**
 * Flush the queue once the counter's script has loaded.
 *
 * The script is `async`, so it may land before or after the first render; both
 * orders have to work. If it is already there, drain now. If not, wait for its
 * `load` — and only its `load`, rather than polling.
 */
export function armTracker(win: TrackerWindow = window): void {
  drain(win);
  const script = win.document?.querySelector("script[data-goatcounter]");
  script?.addEventListener("load", () => drain(win));
}

/** Test seam: the queue is module state, so a test can start from empty. */
export const __resetQueue = (): void => {
  queued.length = 0;
};
