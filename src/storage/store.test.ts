import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "./store.js";
import { RETRY } from "./github.js";
import type { Db } from "../core/types.js";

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

let fetchMock: ReturnType<typeof vi.fn>;
const realDelays = [...RETRY.delaysMs];

beforeEach(() => {
  RETRY.delaysMs = realDelays.map(() => 0);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  RETRY.delaysMs = [...realDelays];
  vi.unstubAllGlobals();
});

describe("Store", () => {
  it("reports a first run when no document exists", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, {}));
    const store = await Store.open(TOKEN);
    expect(store.isFirstRun).toBe(true);
    expect(store.snapshot().players).toEqual([]);
  });

  it("derives standings from the document rather than reading them", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));
    const store = await Store.open(TOKEN);
    expect(store.standings().get("andrii")).toMatchObject({ rating: 1500, stars: 3, setsPlayed: 0 });
  });

  it("applies a change only once GitHub has accepted it", async () => {
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(200, { content: { sha: "sha2" } }));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    expect(outcome.ok).toBe(true);
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "vika"]);
    // The next write must carry the sha GitHub just returned.
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { content: { sha: "sha3" } }));
    await store.commit(() => undefined, "noop");
    const body = JSON.parse((fetchMock.mock.calls[2]![1] as RequestInit).body as string) as { sha: string };
    expect(body.sha).toBe("sha2");
  });

  it("keeps a change GitHub could not store, and says it is not synced", async () => {
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValue(jsonResponse(500, {}));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    expect(outcome).toMatchObject({ ok: true, synced: false });
    // On screen, and honestly marked as waiting (ADR 0005).
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "vika"]);
    expect(store.unsynced).toBe(1);
    expect(store.syncProblem).toMatch(/^Nothing was saved/);
  });

  it("re-applies the change to the other side's document on a conflict", async () => {
    const theirs = dbWith(["Andrii", "Dmytro"]);
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValueOnce(docResponse(theirs, "theirs"))
      .mockResolvedValueOnce(jsonResponse(200, { content: { sha: "merged" } }));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    expect(outcome).toEqual({ ok: true, synced: true });
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "dmytro", "vika"]);
    const retried = JSON.parse((fetchMock.mock.calls[3]![1] as RequestInit).body as string) as { sha: string };
    expect(retried.sha).toBe("theirs");
  });

  it("adopts the other side's document when the re-applied write conflicts again", async () => {
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "theirs"))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro", "Marta"]), "newest"));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.kind !== "conflict") throw new Error("expected a conflict");
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "dmytro", "marta"]);
  });

  it("treats a conflict as success when an earlier attempt already landed", async () => {
    // The first PUT 500s after GitHub has committed it; the retry then
    // conflicts, and the re-read shows exactly what we were writing.
    const ours = dbWith(["Andrii", "Vika"]);
    ours.players[1]!.seedRating = 1650;
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValueOnce(docResponse(ours, "landed"));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    expect(outcome).toEqual({ ok: true, synced: true });
    expect(store.unsynced).toBe(0);
    // Not applied a second time.
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "vika"]);
    expect(fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === "PUT")).toHaveLength(2);
  });

  it("never empties the document when a conflict's re-read fails (#25)", async () => {
    fetchMock
      .mockResolvedValueOnce(docResponse(dbWith(["Andrii", "Dmytro"]), "sha1"))
      .mockResolvedValueOnce(jsonResponse(409, {}))
      .mockResolvedValue(jsonResponse(500, {}));

    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players.push({ id: "vika", name: "Vika", active: true, seedRating: 1650 });
    }, "add Vika");

    // Kept as unsynced, on top of the document that was loaded — not swapped
    // for an empty one, and not mistaken for a first run.
    expect(outcome).toMatchObject({ ok: true, synced: false });
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii", "dmytro", "vika"]);
    expect(store.isFirstRun).toBe(false);

    // And the flush still carries the sha that was loaded.
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { content: { sha: "sha2" } }));
    await store.sync();
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as { sha: string };
    expect(body.sha).toBe("sha1");
    expect(store.unsynced).toBe(0);
  });

  it("never replaces an existing document with an empty one", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));
    const store = await Store.open(TOKEN);
    const outcome = await store.commit((draft) => {
      draft.players = [];
    }, "wipe");

    expect(outcome.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii"]);
  });

  it("opens through a 500 on the first read", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, {})).mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));
    const store = await Store.open(TOKEN);
    expect(store.isFirstRun).toBe(false);
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii"]);
  });

  it("refuses to open on a failed read rather than showing an empty pool", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {}));
    await expect(Store.open(TOKEN)).rejects.toThrow(/GitHub's side/);
  });

  it("does not mutate the live document when the mutation throws", async () => {
    fetchMock.mockResolvedValueOnce(docResponse(dbWith(["Andrii"]), "sha1"));
    const store = await Store.open(TOKEN);

    await expect(
      store.commit(() => {
        throw new Error("boom");
      }, "bad"),
    ).rejects.toThrow("boom");
    expect(store.snapshot().players.map((p) => p.id)).toEqual(["andrii"]);
  });
});
