import type { Db } from "../core/types.js";

/**
 * The copy of the document kept on this phone (#25, #27).
 *
 * Written after every change, synced or not, so that a reload, a dead battery
 * or the hall wifi dropping mid-evening cannot cost the results already typed
 * in. `pending` lists the changes GitHub has not accepted yet, as their commit
 * messages; `sha` is the stored version they were made on top of.
 *
 * This lives only in the browser. Nothing about the document in the data repo
 * changes because of it.
 */
export const LOCAL_COPY_KEY = "teambalance.localCopy";

export interface LocalCopy {
  db: Db;
  sha: string | null;
  pending: string[];
  savedAt: string;
}

export function readLocalCopy(): LocalCopy | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(LOCAL_COPY_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as LocalCopy;
    if (
      parsed.db?.schemaVersion !== 1 ||
      !Array.isArray(parsed.db.players) ||
      !Array.isArray(parsed.db.sessions) ||
      !Array.isArray(parsed.pending)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Best effort: a full or disabled storage must not stop a write to GitHub. */
export function writeLocalCopy(copy: LocalCopy): void {
  try {
    localStorage.setItem(LOCAL_COPY_KEY, JSON.stringify(copy));
  } catch {
    // Nothing useful to do; the in-memory document and GitHub are unaffected.
  }
}
