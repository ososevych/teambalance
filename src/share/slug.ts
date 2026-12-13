import type { Session } from "../core/types.js";

/**
 * A session's URL slug — the name of its share page.
 *
 * Shared by the build script that **writes** `dist/s/<slug>.html` and the app
 * that **links to it**. One rule in one place: if these two ever disagreed the
 * share button would hand out a 404, and only on the sessions where a slug
 * collided, which is the kind of bug that ships.
 *
 * The slug is the session's date. Two sessions on one afternoon — a practice
 * run and the real thing — collide, so the second takes a `-2` suffix, the same
 * way a session id is made unique.
 *
 * Derived from the id rather than from position, so deleting an earlier session
 * cannot renumber a later one's slug: a link already pasted into a group chat
 * has to keep working.
 */
export function slugOf(id: string, taken: ReadonlySet<string>): string {
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(id)?.[1] ?? id.replace(/[^\w-]/g, "");
  if (!taken.has(date)) return date;
  for (let n = 2; ; n += 1) {
    const candidate = `${date}-${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Every session's slug, keyed by id.
 *
 * Takes the sessions **in log order**, because that is the order collisions are
 * resolved in — handing it a reversed list would swap which of two sessions on
 * one day gets the bare date.
 */
export function slugsFor(sessions: readonly Pick<Session, "id">[]): Map<string, string> {
  const taken = new Set<string>();
  const slugs = new Map<string, string>();
  for (const session of sessions) {
    const slug = slugOf(session.id, taken);
    taken.add(slug);
    slugs.set(session.id, slug);
  }
  return slugs;
}
