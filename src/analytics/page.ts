/**
 * What to call each page, for the visit counter.
 *
 * Pure, and deliberately separate from the sending: deciding *what is
 * recorded about people* is the part worth being able to read in one screen
 * and pin down in tests. `track.ts` only puts it on the wire.
 *
 * ## Why not just send the URL
 *
 * The real URL carries the router's query string — `?player=cheba`,
 * `?session=2026-12-13T10:10:45.096Z`. Left alone, a counter records that
 * verbatim, and the result is an unreadable list where one session appears
 * under several spellings depending on how it was reached.
 *
 * So a page is named here instead, and the name is chosen rather than
 * inherited:
 *
 * - **Which player's profile was opened is recorded**, by id. That is the
 *   question the counter exists to answer. It is a count of openings and never
 *   of who did the opening — the counter sets no cookie and keeps no visitor
 *   identity — but it does mean a view ranking of nineteen named people
 *   exists, which is why the dashboard says so out loud (ADR 0003: the players
 *   are told what this page is, not left to assume).
 * - **A session is named by its share slug**, not its id, so `/session/2026-12-13`
 *   matches the link that was pasted into the group chat.
 * - **Nothing else from the URL survives.** There is no other query parameter
 *   today, and this is the point where a future one would have to be let in
 *   deliberately rather than by default.
 */

/** A page as the app actually rendered it — not as the URL asked for it. */
export type Page =
  | { kind: "pool" }
  | { kind: "sessions" }
  | { kind: "about" }
  | { kind: "player"; id: string; name: string }
  | { kind: "session"; slug: string; label: string }
  /** The standings could not be loaded. Counted so a bad afternoon for the
   *  data read is visible as something other than a quiet drop in traffic. */
  | { kind: "error" };

export interface PageView {
  /** Path recorded against. Always starts with `/`, never has a query string. */
  path: string;
  /** Human-readable name, so the counter's own list reads like the site. */
  title: string;
}

/** Keep a hand-edited id from turning into a second path segment. */
const safe = (value: string): string =>
  value.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "unknown";

export function pageViewOf(page: Page): PageView {
  switch (page.kind) {
    case "pool":
      return { path: "/pool", title: "The pool" };
    case "sessions":
      return { path: "/sessions", title: "Sessions" };
    case "about":
      return { path: "/about", title: "How it works" };
    case "player":
      return { path: `/player/${safe(page.id)}`, title: page.name };
    case "session":
      return { path: `/session/${safe(page.slug)}`, title: page.label };
    case "error":
      return { path: "/error", title: "Could not load" };
  }
}
