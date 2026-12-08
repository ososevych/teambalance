import { loadDocument, saveDocument, type LoadedDocument, type SaveOutcome } from "./github.js";
import { replay } from "../core/replay.js";
import type { Db, Standings } from "../core/types.js";

const sameDocument = (a: Db, b: Db): boolean => JSON.stringify(a) === JSON.stringify(b);

const isEmpty = (db: Db): boolean => db.players.length === 0 && db.sessions.length === 0;

/**
 * Holds the loaded document and the blob sha that every write needs.
 *
 * `commit` applies the change to a copy first and only swaps it in once GitHub
 * has accepted it. So a failed write leaves the in-memory state exactly as it
 * was, and the screen cannot drift away from what is actually stored — which
 * is the failure mode that matters when there is no offline queue.
 */

export class Store {
  private constructor(
    private readonly token: string,
    private db: Db,
    private sha: string | null,
  ) {}

  static async open(token: string): Promise<Store> {
    const loaded: LoadedDocument = await loadDocument(token);
    return new Store(token, loaded.db, loaded.sha);
  }

  /** The current document. Treat as read-only; change it through `commit`. */
  snapshot(): Db {
    return this.db;
  }

  /** Whether a document exists yet in the repo. */
  get isFirstRun(): boolean {
    return this.sha === null;
  }

  /** Every rating, counter and star band, derived (ADR 0002). */
  standings(): Standings {
    return replay(this.db);
  }

  /**
   * Apply a change and persist it.
   *
   * On a conflict the fresher document is re-read and the change is applied
   * to it again, once (#25, #27). Two things make that safe:
   *
   * - If the re-read document is already exactly what we were writing, an
   *   earlier attempt landed and only its response was lost. That is a success,
   *   and re-applying would record the change twice.
   * - A conflict whose re-read failed comes back from `putFile` as a plain
   *   failure, so the local document and sha stay exactly as they were.
   *
   * And whatever happens, a document that exists is never replaced by an empty
   * one: that is never a change anybody made on purpose from this screen.
   */
  async commit(mutate: (draft: Db) => void, message: string): Promise<SaveOutcome> {
    const draft = structuredClone(this.db);
    mutate(draft);

    const first = await this.write(draft, this.sha, message);
    if (first.ok || first.kind !== "conflict") return this.settle(first, draft);

    const theirs = first.theirs;
    if (theirs.sha !== null && sameDocument(theirs.db, draft)) {
      return this.settle({ ok: true, sha: theirs.sha }, draft);
    }

    const rebased = structuredClone(theirs.db);
    mutate(rebased);
    const second = await this.write(rebased, theirs.sha, message);
    if (!second.ok && second.kind !== "conflict") {
      // The fresher document is real, so adopt it even though our change is not in it.
      this.db = theirs.db;
      this.sha = theirs.sha;
      return second;
    }
    return this.settle(second, rebased);
  }

  private async write(db: Db, sha: string | null, message: string): Promise<SaveOutcome> {
    if (sha !== null && isEmpty(db)) {
      return {
        ok: false,
        kind: "failed",
        message: "Nothing was saved — that would have replaced all the stored data with an empty document.",
      };
    }
    return saveDocument(this.token, db, sha, message);
  }

  private settle(outcome: SaveOutcome, written: Db): SaveOutcome {
    if (outcome.ok) {
      this.db = written;
      this.sha = outcome.sha;
    } else if (outcome.kind === "conflict") {
      this.db = outcome.theirs.db;
      this.sha = outcome.theirs.sha;
    }
    return outcome;
  }

  /** Discard local state and re-read. */
  async reload(): Promise<void> {
    const loaded = await loadDocument(this.token);
    this.db = loaded.db;
    this.sha = loaded.sha;
  }

  /** Deliberately corrupt the sha. Used only by the write-path self-check. */
  forceStaleShaForTesting(): void {
    this.sha = "0000000000000000000000000000000000000000";
  }
}
