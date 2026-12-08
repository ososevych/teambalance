import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "./store.js";
import { RETRY } from "./github.js";
import { LOCAL_COPY_KEY, readLocalCopy, type LocalCopy } from "./localCopy.js";
import type { Db } from "../core/types.js";

/**
 * Changes GitHub could not store are kept on the phone, survive a reload, and
 * go out when the connection is back (ADR 0005).
 */

const TOKEN = "github_pat_example";

const base64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const jsonResponse = (status: number, body: unknown): Response =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as Response;

const dbWith = (names: string[]): Db => ({
  schemaVersion: 1,
  players: names.map((name) => ({ id: name.toLowerCase(), name, active: true, seedRating: 1500 })),
  sessions: [],
});

const docResponse = (db: Db, sha: string) => jsonResponse(200, { content: base64(JSON.stringify(db)), sha });
const accepted = (sha: string) => jsonResponse(200, { content: { sha } });
const down = () => jsonResponse(503, {});

const addPlayer = (name: string) => (draft: Db) => {
  draft.players.push({ id: name.toLowerCase(), name, active: true, seedRating: 1500 });
};

const puts = () =>
  fetchMock.mock.calls
    .filter((call) => (call[1] as RequestInit | undefined)?.method === "PUT")
    .map((call) => JSON.parse((call[1] as RequestInit).body as string) as { sha?: string; message: string; content: string });

const decode = (content: string): Db => {
  const binary = atob(content);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))) as Db;
};

const ids = (db: Db) => db.players.map((p) => p.id);

let fetchMock: ReturnType<typeof vi.fn>;
let storage: Map<string, string>;
const realDelays = [...RETRY.delaysMs];

beforeEach(() => {
  RETRY.delaysMs = realDelays.map(() => 0);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
});

afterEach(() => {
  RETRY.delaysMs = [...realDelays];
  vi.unstubAllGlobals();
});

const seedLocalCopy = (copy: Omit<LocalCopy, "savedAt">) =>
  storage.set(LOCAL_COPY_KEY, JSON.stringify({ ...copy, savedAt: "2026-12-06T19:00:00.000Z" }));

describe("the local copy", () => {
  it("is written on every change, synced or not", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1")).mockResolvedValueOnce(accepted("sha2"));
    const store = await Store.open(TOKEN);
    expect(readLocalCopy()).toMatchObject({ sha: "sha1", pending: [] });

    await store.commit(addPlayer("Vika"), "add Vika");
    expect(readLocalCopy()).toMatchObject({ sha: "sha2", pending: [] });
    expect(ids(readLocalCopy()!.db)).toEqual(["andrii", "vika"]);

    fetchMock.mockResolvedValue(down());
    await store.commit(addPlayer("Marta"), "add Marta");
    expect(readLocalCopy()).toMatchObject({ sha: "sha2", pending: ["add Marta"] });
    expect(ids(readLocalCopy()!.db)).toEqual(["andrii", "vika", "marta"]);
  });

  it("ignores a copy it cannot make sense of", () => {
    storage.set(LOCAL_COPY_KEY, "{ not json");
    expect(readLocalCopy()).toBeNull();
    storage.set(LOCAL_COPY_KEY, JSON.stringify({ db: { schemaVersion: 2 }, pending: [] }));
    expect(readLocalCopy()).toBeNull();
  });
});

describe("restoring after a reload", () => {
  it("picks up unsynced changes made on top of what is still stored", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));

    const store = await Store.open(TOKEN);
    expect(ids(store.snapshot())).toEqual(["andrii", "vika"]);
    expect(store.unsynced).toBe(1);

    fetchMock.mockResolvedValueOnce(accepted("sha2"));
    await store.sync();
    expect(store.unsynced).toBe(0);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]).toMatchObject({ sha: "sha1", message: "add Vika" });
  });

  it("drops the queue when the stored document already has the changes", async () => {
    // The flush landed before the reload; only its answer went missing.
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Vika"]), "sha2"));

    const store = await Store.open(TOKEN);
    expect(store.unsynced).toBe(0);
    expect(store.diverged).toBe(false);
    expect(readLocalCopy()).toMatchObject({ sha: "sha2", pending: [] });
  });

  it("asks rather than guesses when the stored document moved on", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "sha2"));

    const store = await Store.open(TOKEN);
    expect(store.diverged).toBe(true);
    // The phone's version stays on screen until the organizer chooses.
    expect(ids(store.snapshot())).toEqual(["andrii", "vika"]);
    await store.sync();
    expect(puts()).toHaveLength(0);
  });

  it("opens from the phone's copy when GitHub cannot be read, and says so", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValue(down());

    const store = await Store.open(TOKEN);
    expect(ids(store.snapshot())).toEqual(["andrii", "vika"]);
    expect(store.unsynced).toBe(1);
    expect(store.syncProblem).toMatch(/copy saved on this phone/);
  });

  it("re-reads on Try again after opening from a synced copy", async () => {
    seedLocalCopy({ db: dbWith(["Andrii"]), sha: "sha1", pending: [] });
    fetchMock.mockResolvedValue(down());
    const store = await Store.open(TOKEN);
    expect(store.syncProblem).not.toBeNull();

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "sha2"));
    await store.sync();
    expect(store.syncProblem).toBeNull();
    expect(ids(store.snapshot())).toEqual(["andrii", "dmytro"]);
  });

  it("still refuses to open on a failed read with no copy, or an empty one", async () => {
    fetchMock.mockResolvedValue(down());
    await expect(Store.open(TOKEN)).rejects.toThrow(/GitHub's side/);

    seedLocalCopy({ db: dbWith([]), sha: null, pending: [] });
    await expect(Store.open(TOKEN)).rejects.toThrow(/GitHub's side/);
  });

  it("sends a rejected token to the token screen even with a copy", async () => {
    seedLocalCopy({ db: dbWith(["Andrii"]), sha: "sha1", pending: [] });
    fetchMock.mockResolvedValue(jsonResponse(401, {}));
    await expect(Store.open(TOKEN)).rejects.toThrow(/expired or been revoked/);
    // The copy is not thrown away; it is there after a new token.
    expect(readLocalCopy()).not.toBeNull();
  });
});

describe("flushing the queue", () => {
  it("sends every waiting change in one write, in order, on the original sha", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1")).mockResolvedValue(down());
    const store = await Store.open(TOKEN);
    await store.commit(addPlayer("Vika"), "add Vika");
    await store.commit(addPlayer("Marta"), "add Marta");
    expect(store.unsynced).toBe(2);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(accepted("sha2"));
    await store.sync();

    expect(puts()).toHaveLength(1);
    expect(puts()[0]).toMatchObject({ sha: "sha1", message: "add Vika; add Marta" });
    expect(ids(decode(puts()[0]!.content))).toEqual(["andrii", "vika", "marta"]);
    expect(store.unsynced).toBe(0);
    expect(store.syncProblem).toBeNull();
  });

  it("goes out with the next change once the connection is back", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1")).mockResolvedValue(down());
    const store = await Store.open(TOKEN);
    await store.commit(addPlayer("Vika"), "add Vika");

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(accepted("sha2"));
    const outcome = await store.commit(addPlayer("Marta"), "add Marta");

    expect(outcome).toEqual({ ok: true, synced: true });
    expect(puts()).toHaveLength(1);
    expect(ids(decode(puts()[0]!.content))).toEqual(["andrii", "vika", "marta"]);
  });

  it("keeps the queue when the flush fails again", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1")).mockResolvedValue(down());
    const store = await Store.open(TOKEN);
    await store.sync();
    expect(store.unsynced).toBe(1);
    expect(store.syncProblem).toMatch(/^Nothing was saved/);
    expect(readLocalCopy()).toMatchObject({ pending: ["add Vika"] });
  });

  it("counts a conflict as stored when GitHub already has exactly this document", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Vika"]), "landed"));
    const store = await Store.open(TOKEN);
    await store.sync();
    expect(store.unsynced).toBe(0);
    expect(store.diverged).toBe(false);
    expect(readLocalCopy()).toMatchObject({ sha: "landed", pending: [] });
  });

  it("lets the organizer keep the phone's version over a moved-on document", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "sha2"));
    const store = await Store.open(TOKEN);

    // While diverged, a new change waits too rather than being written blind.
    fetchMock.mockReset();
    const outcome = await store.commit(addPlayer("Marta"), "add Marta");
    expect(outcome).toMatchObject({ ok: true, synced: false });
    expect(puts()).toHaveLength(0);

    fetchMock.mockResolvedValueOnce(accepted("sha3"));
    await store.resolve("mine");
    expect(puts()[0]).toMatchObject({ sha: "sha2", message: "add Vika; add Marta" });
    expect(store.unsynced).toBe(0);
    expect(store.diverged).toBe(false);
  });

  it("lets the organizer drop the phone's changes for the stored data", async () => {
    seedLocalCopy({ db: dbWith(["Andrii", "Vika"]), sha: "sha1", pending: ["add Vika"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "sha2"));
    const store = await Store.open(TOKEN);

    await store.resolve("stored");
    expect(ids(store.snapshot())).toEqual(["andrii", "dmytro"]);
    expect(store.unsynced).toBe(0);
    expect(readLocalCopy()).toMatchObject({ sha: "sha2", pending: [] });
    expect(puts()).toHaveLength(0);
  });

  it("never restores an empty copy over a stored document", async () => {
    seedLocalCopy({ db: dbWith([]), sha: "sha1", pending: ["oops"] });
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));
    const store = await Store.open(TOKEN);
    await store.sync();
    expect(ids(store.snapshot())).toEqual(["andrii"]);
    expect(store.unsynced).toBe(0);
    expect(puts()).toHaveLength(0);
  });
});
