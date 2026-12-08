import { isCredentialProblem, loadDocument, saveDocument, StorageError, type LoadedDocument, type SaveOutcome } from "./github.js";
import { readLocalCopy, writeLocalCopy } from "./localCopy.js";
import { replay } from "../core/replay.js";
import type { Db, Standings } from "../core/types.js";

const sameDocument = (a: Db, b: Db): boolean => JSON.stringify(a) === JSON.stringify(b);

const isEmpty = (db: Db): boolean => db.players.length === 0 && db.sessions.length === 0;

/**
 * What a change came to.
 *
 * `ok: true, synced: false` is the case this layer exists for: GitHub could not
 * be reached, so the change is on screen and kept on this phone, and it is
 * still waiting to be stored. The screen says so until it is.
 */
export type CommitOutcome =
  | { ok: true; synced: true }
  | { ok: true; synced: false; message: string }
  | { ok: false; kind: "conflict" | "failed"; message: string };

const EMPTY_REFUSED = "Nothing was saved — that would have replaced all the stored data with an empty document.";

/**
 * Holds the document, the blob sha every write needs, and any changes GitHub
 * has not accepted yet.
 *
 * A change is applied to a copy and written. If GitHub accepts it, the copy
 * becomes the document. If GitHub cannot be reached (after `github.ts` has
 * retried), the change is kept anyway — on screen and in the phone's local
 * copy — and marked unsynced, because losing a set's score typed in at the
 * hall is worse than showing it a few seconds before it is stored (ADR 0005).
 * Unsynced changes are sent together, on top of the sha they were made on, the
 * next time anything is written, when the browser comes back online, or when
 * the organizer taps Sync now.
 *
 * Two things never happen: a failed read is never shown as an empty pool, and
 * a document that exists is never replaced by an empty one.
 */
export class Store {
  /** Commit messages of the changes GitHub has not accepted yet, oldest first. */
  private pending: string[] = [];
  /** The stored document, when it moved on while changes waited here. */
  private stored: LoadedDocument | null = null;
  /** Why the last attempt to reach GitHub failed, while that still matters. */
  private problem: string | null = null;
  private flushing: Promise<void> | null = null;

  private constructor(
    private readonly token: string,
    private db: Db,
    private sha: string | null,
  ) {}

  /**
   * Read the document, and pick up whatever this phone kept from last time.
   *
   * If GitHub cannot be read but this phone holds a copy, open from that copy
   * and say so, rather than stranding the organizer on an error screen with
   * the evening's results on the phone. A rejected token still fails: that
   * needs a new token, not a stale copy.
   */
  static async open(token: string): Promise<Store> {
    // An empty copy is never worth restoring over anything: it is either a
    // first run, which GitHub knows about too, or something went wrong.
    const copy = readLocalCopy();
    const local = copy !== null && !isEmpty(copy.db) ? copy : null;

    let loaded: LoadedDocument;
    try {
      loaded = await loadDocument(token);
    } catch (error) {
      if (local === null || isCredentialProblem(error)) throw error;
      const store = new Store(token, local.db, local.sha);
      store.pending = [...local.pending];
      store.problem = `Showing the copy saved on this phone — ${
        error instanceof StorageError ? error.message : "GitHub could not be reached."
      }`;
      return store;
    }

    const store = new Store(token, loaded.db, loaded.sha);
    if (local !== null && local.pending.length > 0) {
      if (sameDocument(local.db, loaded.db)) {
        // They were stored after all; only the answer went missing.
      } else if (local.sha === loaded.sha) {
        store.db = local.db;
        store.pending = [...local.pending];
      } else {
        // Both moved on. Show this phone's version and let the organizer choose.
        store.db = local.db;
        store.sha = local.sha;
        store.pending = [...local.pending];
        store.stored = loaded;
      }
    }
    store.persist();
    return store;
  }

  /** The current document. Treat as read-only; change it through `commit`. */
  snapshot(): Db {
    return this.db;
  }

  /** Whether a document exists yet in the repo. */
  get isFirstRun(): boolean {
    return this.sha === null && this.pending.length === 0;
  }

  /** How many changes are on this phone but not yet stored. */
  get unsynced(): number {
    return this.pending.length;
  }

  /** Why the last attempt to reach GitHub failed, if that still matters. */
  get syncProblem(): string | null {
    return this.problem;
  }

  /** True when the stored document changed while changes were waiting here. */
  get diverged(): boolean {
    return this.stored !== null;
  }

  /** Every rating, counter and star band, derived (ADR 0002). */
  standings(): Standings {
    return replay(this.db);
  }

  /**
   * Apply a change and persist it.
   *
   * On a conflict the fresher document is re-read and the change is applied
   * to it again, once (#25, #27). If the re-read document is already exactly
   * what we were writing, an earlier attempt landed and only its response was
   * lost, which is a success — re-applying would record the change twice.
   */
  async commit(mutate: (draft: Db) => void, message: string): Promise<CommitOutcome> {
    const draft = structuredClone(this.db);
    mutate(draft);
    if (this.sha !== null && isEmpty(draft)) return { ok: false, kind: "failed", message: EMPTY_REFUSED };

    if (this.pending.length > 0) {
      // Earlier changes are still waiting: this one joins them, in order.
      this.db = draft;
      this.pending.push(message);
      this.persist();
      await this.flush();
      return this.afterQueueing();
    }

    const first = await saveDocument(this.token, draft, this.sha, message);
    if (first.ok) return this.accepted(first, draft);
    if (first.kind === "failed") return this.keepUnsynced(draft, message, first.message);

    const theirs = first.theirs;
    if (theirs.sha !== null && sameDocument(theirs.db, draft)) {
      return this.accepted({ ok: true, sha: theirs.sha }, draft);
    }

    // The fresher document is real, so it becomes the base either way.
    this.db = theirs.db;
    this.sha = theirs.sha;
    const rebased = structuredClone(theirs.db);
    mutate(rebased);
    const second = await saveDocument(this.token, rebased, theirs.sha, message);
    if (second.ok) return this.accepted(second, rebased);
    if (second.kind === "failed") return this.keepUnsynced(rebased, message, second.message);

    this.db = second.theirs.db;
    this.sha = second.theirs.sha;
    this.persist();
    return { ok: false, kind: "conflict", message: second.message };
  }

  /**
   * Try to get the phone and GitHub back in step: send what is waiting, or,
   * when the document was opened from this phone's copy, read it fresh.
   */
  async sync(): Promise<void> {
    if (this.pending.length > 0) {
      await this.flush();
      return;
    }
    if (this.problem === null) return;
    try {
      const loaded = await loadDocument(this.token);
      if (this.pending.length > 0) return; // A change arrived meanwhile; it will flush.
      this.db = loaded.db;
      this.sha = loaded.sha;
      this.problem = null;
      this.persist();
    } catch (error) {
      this.problem = `Showing the copy saved on this phone — ${
        error instanceof StorageError ? error.message : "GitHub could not be reached."
      }`;
    }
  }

  /**
   * Settle a divergence. "mine" writes this phone's version over the stored
   * one; "stored" drops the changes waiting here.
   */
  async resolve(choice: "mine" | "stored"): Promise<void> {
    const stored = this.stored;
    if (stored === null) return;
    this.stored = null;
    if (choice === "stored") {
      this.db = stored.db;
      this.sha = stored.sha;
      this.pending = [];
      this.problem = null;
      this.persist();
      return;
    }
    this.sha = stored.sha;
    this.persist();
    await this.flush();
  }

  /** Discard local state, including anything unsynced, and re-read. */
  async reload(): Promise<void> {
    const loaded = await loadDocument(this.token);
    this.db = loaded.db;
    this.sha = loaded.sha;
    this.pending = [];
    this.stored = null;
    this.problem = null;
    this.persist();
  }

  /** Deliberately corrupt the sha. Used only by the write-path self-check. */
  forceStaleShaForTesting(): void {
    this.sha = "0000000000000000000000000000000000000000";
  }

  // ------------------------------------------------------------- internals

  private flush(): Promise<void> {
    if (this.flushing !== null) return this.flushing;
    this.flushing = this.flushLoop().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async flushLoop(): Promise<void> {
    // Loops because changes can arrive while a write is in flight.
    while (this.pending.length > 0 && this.stored === null) {
      const db = this.db;
      const sent = this.pending.length;
      if (this.sha !== null && isEmpty(db)) {
        this.problem = EMPTY_REFUSED;
        return;
      }
      const outcome: SaveOutcome = await saveDocument(this.token, db, this.sha, this.pending.join("; "));

      if (!outcome.ok && outcome.kind === "failed") {
        this.problem = outcome.message;
        this.persist();
        return;
      }
      if (!outcome.ok) {
        if (outcome.theirs.sha === null || !sameDocument(outcome.theirs.db, db)) {
          this.stored = outcome.theirs;
          this.problem = "The stored data changed somewhere else while these changes were waiting on this phone.";
          this.persist();
          return;
        }
        // Our earlier attempt landed; only its answer went missing.
        this.sha = outcome.theirs.sha;
      } else {
        this.sha = outcome.sha;
      }
      this.pending = this.pending.slice(sent);
      this.problem = null;
      this.persist();
    }
  }

  private afterQueueing(): CommitOutcome {
    if (this.pending.length === 0) return { ok: true, synced: true };
    return { ok: true, synced: false, message: this.problem ?? "Not synced yet." };
  }

  private accepted(outcome: { ok: true; sha: string }, written: Db): CommitOutcome {
    this.db = written;
    this.sha = outcome.sha;
    this.problem = null;
    this.persist();
    return { ok: true, synced: true };
  }

  private keepUnsynced(written: Db, message: string, reason: string): CommitOutcome {
    this.db = written;
    this.pending = [message];
    this.problem = reason;
    this.persist();
    return { ok: true, synced: false, message: reason };
  }

  private persist(): void {
    writeLocalCopy({ db: this.db, sha: this.sha, pending: this.pending, savedAt: new Date().toISOString() });
  }
}
