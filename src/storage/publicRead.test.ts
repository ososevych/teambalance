import { describe, expect, it, vi } from "vitest";
import { loadPublicDb, PublicReadError } from "./publicRead.js";
import type { Db } from "../core/types.js";

const db: Db = {
  schemaVersion: 1,
  players: [{ id: "a", name: "Zoë Ł", active: true, seedRating: 1500 }],
  sessions: [],
};

const b64 = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const apiOk = (body: Db): Response =>
  ({ ok: true, status: 200, json: async () => ({ content: b64(JSON.stringify(body)) }) }) as Response;
const rawOk = (text: string): Response =>
  ({ ok: true, status: 200, text: async () => text }) as Response;
const status = (code: number): Response =>
  ({ ok: false, status: code, json: async () => ({}), text: async () => "" }) as Response;

describe("the public read path", () => {
  it("sends no credential of any kind", async () => {
    const fetchMock = vi.fn().mockResolvedValue(apiOk(db));
    await loadPublicDb(fetchMock as unknown as typeof fetch);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    // The whole point of ADR 0003: there is nothing to authenticate with.
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });

  it("prefers the Contents API, because an in-progress session must read live", async () => {
    const fetchMock = vi.fn().mockResolvedValue(apiOk(db));
    const loaded = await loadPublicDb(fetchMock as unknown as typeof fetch);
    expect(loaded.source).toBe("api");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as [string])[0]).toContain("api.github.com");
  });

  it("decodes UTF-8 names rather than mangling them", async () => {
    // A latin1 shortcut would silently corrupt half the pool.
    const loaded = await loadPublicDb(vi.fn().mockResolvedValue(apiOk(db)) as unknown as typeof fetch);
    expect(loaded.db.players[0]!.name).toBe("Zoë Ł");
  });

  it("falls back to raw when the hourly API limit is reached", async () => {
    // Expected at the hall, where the whole pool shares one NAT address.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(403))
      .mockResolvedValueOnce(rawOk(JSON.stringify(db)));
    const loaded = await loadPublicDb(fetchMock as unknown as typeof fetch);
    expect(loaded.source).toBe("raw");
    expect((fetchMock.mock.calls[1] as [string])[0]).toContain("raw.githubusercontent.com");
  });

  it("falls back to raw when the API cannot be reached at all", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(rawOk(JSON.stringify(db)));
    expect((await loadPublicDb(fetchMock as unknown as typeof fetch)).source).toBe("raw");
  });

  it("says there is no data rather than failing obscurely on a 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(404));
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toThrow(/no data to show/);
  });

  it("reports both failures when the fallback fails too", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(status(403)).mockResolvedValueOnce(status(500));
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toThrow(
      /hourly API limit reached, and the backup read returned 500/,
    );
  });

  it("refuses data written by a newer schema instead of rendering it wrong", async () => {
    const future = { ...db, schemaVersion: 2 } as unknown as Db;
    const fetchMock = vi.fn().mockResolvedValue(apiOk(future));
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toBeInstanceOf(PublicReadError);
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toThrow(/older than the data/);
  });

  it("rejects a document that is not valid JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ content: b64("{oops") }) } as Response);
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toThrow(/could not be read/);
  });

  it("rejects a document missing players or sessions", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ content: b64('{"schemaVersion":1}') }) } as Response);
    await expect(loadPublicDb(fetchMock as unknown as typeof fetch)).rejects.toThrow(/missing players or sessions/);
  });
});
