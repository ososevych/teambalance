/**
 * @vitest-environment jsdom
 *
 * Smoke tests. There is no browser in CI and only one chance to get Sunday
 * right, so these assert that each screen renders at all, that the court shows
 * what it must, and that the two things the design insists on are actually
 * true: no exact rating ever reaches a player-facing list, and shuffle and
 * rebalance are never both on screen.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountApp } from "./app.js";
import { Store } from "../storage/store.js";
import { RETRY } from "../storage/github.js";
import { generateSplits } from "../core/balance.js";
import { replay } from "../core/replay.js";
import type { Db, Lineup } from "../core/types.js";

const NAMES = ["Andrii", "Dmytro", "Kateryna", "Marta", "Oleksii", "Sergii", "Taras", "Vika", "Ivan", "Bohdan", "Maksym"];

const dbWithPool = (): Db => ({
  schemaVersion: 1,
  players: NAMES.map((name, index) => ({
    id: name.toLowerCase(),
    name,
    active: true,
    // A spread of seeds, as #9's hand-assignment would produce.
    seedRating: [1200, 1350, 1500, 1650, 1800][index % 5] as number,
  })),
  sessions: [],
});

const base64 = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const okJson = (body: unknown): Response =>
  ({ status: 200, ok: true, json: async () => body }) as Response;

const openStore = async (db: Db): Promise<Store> => {
  const fetchMock = vi.fn().mockResolvedValue(okJson({ content: base64(JSON.stringify(db)), sha: "sha1" }));
  vi.stubGlobal("fetch", fetchMock);
  const store = await Store.open("token");
  // Every later write succeeds, so flows can be driven through.
  fetchMock.mockResolvedValue(okJson({ content: { sha: "sha2" } }));
  return store;
};

const mount = (store: Store): HTMLElement => {
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  mountApp({ root, store, avatars: {}, token: "token", onForgetToken: () => undefined });
  return root;
};

const click = async (root: HTMLElement, label: string): Promise<void> => {
  const match = [...root.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes(label));
  if (!match) throw new Error(`no button matching "${label}" in:\n${root.textContent ?? ""}`);
  match.click();
  // Let the commit promise settle.
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  // Keep the retry count, drop the sleeping.
  RETRY.delaysMs = RETRY.delaysMs.map(() => 0);
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

describe("the idle screen", () => {
  it("says there is no session and offers to start one", async () => {
    const root = mount(await openStore(dbWithPool()));
    expect(root.textContent).toContain("No session running");
    expect(root.textContent).toContain("Start a session");
  });

  it("refuses to start with an empty pool, and says why", async () => {
    const root = mount(await openStore({ schemaVersion: 1, players: [], sessions: [] }));
    expect(root.textContent).toContain("at least four players");
    expect([...root.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Start a session");
  });
});

describe("the whole evening", () => {
  it("runs start, split, set, rebalance and end without falling over", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);

    await click(root, "Start a session");
    expect(root.textContent).toContain("Who turned up?");
    expect(root.textContent).toContain("11 here");
    // Eleven is odd, and the screen says what that means rather than hiding it.
    expect(root.textContent).toContain("a player down");

    await click(root, "Make the teams");
    expect(root.textContent).toContain("Gold");
    expect(root.textContent).toContain("Navy");
    expect(root.textContent).toContain("teams 1");

    // Before any set, the escape hatch is a different split - not a rebalance.
    expect(root.textContent).toContain("Try another split");
    expect(root.textContent).not.toContain("Rebalance");

    await click(root, "Save set");
    expect(store.snapshot().sessions[0]!.sets).toHaveLength(1);

    // After a set, the offer flips. Both are never on screen together (#5).
    expect(root.textContent).toContain("Rebalance");
    expect(root.textContent).not.toContain("Try another split");

    await click(root, "Rebalance");
    const session = store.snapshot().sessions[0]!;
    expect(session.lineups).toHaveLength(2);
    // The first lineup keeps its set.
    expect(session.sets.filter((s) => s.lineupSeq === 1)).toHaveLength(1);
    expect(root.textContent).toContain("teams 2");

    await click(root, "End session");
    expect(store.snapshot().sessions[0]!.closedAt).not.toBeNull();
    expect(root.textContent).toContain("That's the evening");
  });

  it("reports the band changes the evening actually produced", async () => {
    // Regression guard for ADR 0004. "Before" used to be computed by replaying
    // with this session left OPEN, which worked only while closing was the act
    // that evaluated bands. Once a band follows the rating immediately, that
    // "before" became identical to "after" and this screen silently claimed
    // nobody ever changed band. Nothing caught it: the old smoke test asserted
    // only the heading.
    const db = dbWithPool();
    const ids = NAMES.map((n) => n.toLowerCase());
    db.sessions = [
      {
        id: "2026-11-29",
        label: "Sun 29 Nov",
        playersOnCourt: 6,
        attendees: ids,
        lineups: [{ seq: 1, sideA: ids.slice(0, 6), sideB: ids.slice(6) }],
        // Six thrashings: more than enough to push a side clear of its band.
        sets: Array.from({ length: 6 }, () => ({
          lineupSeq: 1,
          sideA: { players: ids.slice(0, 6), points: 25 },
          sideB: { players: ids.slice(6), points: 8 },
        })),
        closedAt: null,
      },
    ];

    const root = mount(await openStore(db));
    await click(root, "End session");

    expect(root.textContent).toContain("That's the evening");
    expect(root.textContent).not.toContain("Nobody changed star band");
    // An arrow is only rendered for a player whose band actually moved.
    expect(root.textContent).toMatch(/[▲▼]/);
  });

  it("names the players who moved when rebalancing", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "Rebalance");

    expect(root.textContent).toContain("moved");
    expect(store.snapshot().sessions[0]!.lineups[1]!.note).toMatch(/^swapped /);
  });

  it("rebalances away from every lineup played tonight, not just the last", async () => {
    // Regression guard for #51. The balancer can do this, but only if the
    // Rebalance button hands it the session in progress. Without it, the
    // second rebalance only moves away from lineup 2 and drifts back towards
    // the pairs of lineup 1.
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "Rebalance");
    await click(root, "Save set");

    const db = store.snapshot();
    const session = db.sessions[0]!;
    const args = {
      attendees: session.attendees,
      standings: replay(db),
      playersOnCourt: session.playersOnCourt,
      pastSessions: db.sessions.filter((s) => s.closedAt !== null),
      currentLineup: { sideA: session.lineups[1]!.sideA },
    };
    const varied = generateSplits({ ...args, currentSession: session }).shortlist[0]!;
    const lastOnly = generateSplits(args).shortlist[0]!;

    // Gold and Navy are only labels: the same two groups on swapped sides is
    // the same split.
    const split = (l: Pick<Lineup, "sideA" | "sideB">) =>
      [[...l.sideA].sort().join(","), [...l.sideB].sort().join(",")].sort().join(" | ");
    // The scenario must actually tell the two behaviours apart.
    expect(split(varied)).not.toBe(split(lastOnly));

    await click(root, "Rebalance");
    const lineups = store.snapshot().sessions[0]!.lineups;
    expect(lineups).toHaveLength(3);
    expect(split(lineups[2]!)).toBe(split(varied));
  });

  it("refuses a drawn set rather than storing nonsense", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    // Drive Navy up to 25 so both sides read 25.
    const plus = [...root.querySelectorAll("button")].filter((b) => b.getAttribute("aria-label")?.includes("more point for Navy"));
    for (let i = 0; i < 5; i += 1) plus[0]!.click();
    await click(root, "Save set");

    expect(root.textContent).toContain("cannot be a draw");
    expect(store.snapshot().sessions[0]!.sets).toHaveLength(0);
  });
});

describe("the invariant", () => {
  it("never renders an exact rating anywhere a player could read it", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    // Seeds are 1200/1350/1500/1650/1800. None of them may appear as text.
    for (const seed of [1200, 1350, 1500, 1650, 1800]) {
      expect(root.textContent).not.toContain(String(seed));
    }
    // Stars are shown instead.
    await click(root, "Pool");
    expect(root.textContent).toContain("★");
  });
});

describe("write failures", () => {
  it("keeps the set on the phone and says plainly that it is not synced", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 500, ok: false, json: async () => ({}) } as Response));
    await click(root, "Save set");

    // The score typed in is not lost (ADR 0005)…
    expect(store.snapshot().sessions[0]!.sets).toHaveLength(1);
    // …and the screen does not pretend it is stored.
    expect(root.textContent).toContain("Not synced yet — 1 change kept on this phone");
    expect(root.textContent).toContain("Nothing was saved");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson({ content: { sha: "sha3" } })));
    await click(root, "Sync now");
    expect(store.unsynced).toBe(0);
    expect(root.textContent).not.toContain("Not synced yet");
  });

  it("sends what is waiting as soon as the browser is back online", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await click(root, "Save set");
    expect(root.textContent).toContain("Not synced yet");

    const back = vi.fn().mockResolvedValue(okJson({ content: { sha: "sha3" } }));
    vi.stubGlobal("fetch", back);
    window.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(back).toHaveBeenCalledTimes(1);
    expect(store.unsynced).toBe(0);
    expect(root.textContent).not.toContain("Not synced yet");
  });

  it("asks which version to keep when the stored data moved on meanwhile", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 500, ok: false, json: async () => ({}) } as Response));
    await click(root, "Make the teams");

    // Somebody else wrote in between: the flush conflicts and the re-read differs.
    const elsewhere = dbWithPool();
    elsewhere.players[0]!.name = "Andrii K.";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({ status: 409, ok: false, json: async () => ({}) } as Response)
        .mockResolvedValueOnce(okJson({ content: base64(JSON.stringify(elsewhere)), sha: "elsewhere" })),
    );
    await click(root, "Sync now");

    expect(store.diverged).toBe(true);
    expect(root.textContent).toContain("changed somewhere else");
    await click(root, "Use the stored data");
    expect(store.diverged).toBe(false);
    expect(store.unsynced).toBe(0);
    expect(root.textContent).toContain("No session running");
  });
});

describe("player management", () => {
  const type = (root: HTMLElement, selector: string, value: string): void => {
    const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!field) throw new Error(`no ${selector}`);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("offers to add players when the pool is empty, instead of a dead end", async () => {
    const root = mount(await openStore({ schemaVersion: 1, players: [], sessions: [] }));
    expect(root.textContent).toContain("at least four players");
    await click(root, "Add players");
    expect(root.textContent).toContain("Paste names");
  });

  it("previews a paste before anything is written, and ignores the sheet's furniture", async () => {
    const store = await openStore({ schemaVersion: 1, players: [], sessions: [] });
    const root = mount(store);
    await click(root, "Add players");

    type(root, "textarea", "1. Nameless One\n2. Second Person\n29,17 PLN\nhttps://example.com/x");

    expect(root.textContent).toContain("Will add 2");
    expect(root.textContent).toContain("Ignored 2 lines");
    // Still nothing written.
    expect(store.snapshot().players).toHaveLength(0);

    await click(root, "Add 2 players");
    expect(store.snapshot().players.map((p) => p.name)).toEqual(["Nameless One", "Second Person"]);
    // Default starting level is three stars, the middle band.
    expect(store.snapshot().players.every((p) => p.seedRating === 1500)).toBe(true);
  });

  it("flags names already in the pool rather than duplicating them", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Manage players");
    await click(root, "Add players");

    type(root, "textarea", "Andrii\nBrand New");
    expect(root.textContent).toContain("Already in the pool");
    await click(root, "Add 1 player");
    expect(store.snapshot().players.filter((p) => p.name === "Andrii")).toHaveLength(1);
  });

  it("corrects a starting level and re-settles the history", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Manage players");
    await click(root, "Kateryna");

    expect(root.textContent).toContain("Starting level");
    // Kateryna is seeded at three stars; promote the seed to five.
    const five = [...root.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "5 stars");
    five!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.snapshot().players.find((p) => p.id === "kateryna")!.seedRating).toBe(1800);
  });

  it("renames a player", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Manage players");
    await click(root, "Vika");
    type(root, ".card input", "Vika K.");
    await click(root, "Save name");
    expect(store.snapshot().players.find((p) => p.id === "vika")!.name).toBe("Vika K.");
  });

  it("refuses to delete someone who has played, and says what to do instead", async () => {
    const db = dbWithPool();
    const store = await openStore(db);
    const root = mount(store);

    // Play one set so everyone on court has history.
    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "Pool");
    await click(root, "Manage players");

    const played = store.snapshot().sessions[0]!.sets[0]!.sideA.players[0] as string;
    const name = store.snapshot().players.find((p) => p.id === played)!.name;
    await click(root, name);

    expect(root.textContent).toContain("cannot be deleted");
    expect(root.textContent).toContain("Mark them inactive");
    expect([...root.querySelectorAll("button")].some((b) => b.textContent === "Delete")).toBe(false);
  });

  it("deletes someone who has never played", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Manage players");
    await click(root, "Ivan");
    await click(root, "Delete");
    expect(store.snapshot().players.map((p) => p.id)).not.toContain("ivan");
  });
});

describe("throwing away a practice run", () => {
  it("deletes a session and puts every rating back exactly", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);

    const before = JSON.stringify([...store.standings().entries()].sort());

    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "Rebalance");
    await click(root, "Save set");
    await click(root, "End session");
    expect(JSON.stringify([...store.standings().entries()].sort())).not.toBe(before);

    // The summary screen offers to bin it straight away.
    await click(root, "Delete this session");
    expect(root.textContent).toContain("Really delete");
    await click(root, "Really delete");

    expect(store.snapshot().sessions).toHaveLength(0);
    expect(JSON.stringify([...store.standings().entries()].sort())).toBe(before);
  });

  it("asks before deleting, and keeps the session if told to", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "End session");
    await click(root, "Done");

    await click(root, "Sessions (1)");
    await click(root, "Delete");
    await click(root, "Keep");
    expect(store.snapshot().sessions).toHaveLength(1);
  });

  it("can reopen a session ended by mistake", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");
    await click(root, "Save set");
    await click(root, "End session");
    await click(root, "Done");

    await click(root, "Sessions (1)");
    await click(root, "Reopen");
    expect(store.snapshot().sessions[0]!.closedAt).toBeNull();
    // Back on the court, with the set still there.
    expect(root.textContent).toContain("teams 1 · 1 set");
  });
});

describe("reading the court", () => {
  /** A pool where one split is clearly lopsided and another is clearly even. */
  const lopsided = (): Db => ({
    schemaVersion: 1,
    players: [
      ["strong-a", 1800],
      ["strong-b", 1800],
      ["weak-a", 1200],
      ["weak-b", 1200],
    ].map(([id, seed]) => ({
      id: id as string,
      name: (id as string).toUpperCase(),
      active: true,
      seedRating: seed as number,
    })),
    sessions: [],
  });

  it("names which side is stronger instead of only showing a gap", async () => {
    const store = await openStore(lopsided());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    // The balancer pairs a strong with a weak player, so this split is even.
    expect(root.textContent).toContain("even match");
    expect(root.textContent).not.toContain("stronger ·");
  });

  it("says which side and by what chance when a split is lopsided", async () => {
    const store = await openStore(lopsided());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    // Force a stacked lineup: both strong players on Gold.
    await store.commit((draft) => {
      const lineup = draft.sessions[0]!.lineups[0]!;
      lineup.sideA = ["strong-a", "strong-b"];
      lineup.sideB = ["weak-a", "weak-b"];
    }, "stack the teams");
    mount(store);
    const stacked = document.body.firstElementChild as HTMLElement;

    expect(stacked.textContent).toContain("Gold stronger");
    expect(stacked.textContent).toMatch(/\d\d%/);
    // And marked on the half itself, where the eye already is.
    expect(stacked.querySelector(".side-gold .fav-badge")).not.toBeNull();
    expect(stacked.querySelector(".side-navy .fav-badge")).toBeNull();
  });

  it("marks Navy when Navy is the stronger side, so Gold is not assumed", async () => {
    const store = await openStore(lopsided());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    await store.commit((draft) => {
      const lineup = draft.sessions[0]!.lineups[0]!;
      lineup.sideA = ["weak-a", "weak-b"];
      lineup.sideB = ["strong-a", "strong-b"];
    }, "stack the other way");
    mount(store);
    const stacked = document.body.firstElementChild as HTMLElement;

    expect(stacked.textContent).toContain("Navy stronger");
    expect(stacked.querySelector(".side-navy .fav-badge")).not.toBeNull();
    expect(stacked.querySelector(".side-gold .fav-badge")).toBeNull();
  });

  it("orders each roster by star band, strongest first", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    for (const side of root.querySelectorAll(".half .roster")) {
      const bands = [...side.querySelectorAll("li .stars")].map(
        (node) => (node.textContent ?? "").split("☆")[0]!.length,
      );
      const sorted = [...bands].sort((x, y) => y - x);
      expect(bands).toEqual(sorted);
    }
  });

  it("shows a star row for every player on court", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");
    await click(root, "Make the teams");

    const names = root.querySelectorAll(".half .roster li .n").length;
    const stars = root.querySelectorAll(".half .roster li .stars").length;
    expect(names).toBe(11);
    expect(stars).toBe(11);
  });
});

describe("the registration import", () => {
  const sheetReply = (names: Array<[number | null, string]>): Response =>
    ({
      status: 200,
      ok: true,
      text: async () =>
        "/*O_o*/\ngoogle.visualization.Query.setResponse(" +
        JSON.stringify({
          status: "ok",
          table: {
            rows: [
              { c: [null, { v: "Player" }, { v: "Pay by" }] },
              ...names.map(([place, name]) => ({
                c: [place === null ? null : { v: place, f: String(place) }, { v: name }, { v: "MultiSport" }],
              })),
            ],
          },
        }) +
        ");",
    }) as Response;

  /** This browser already remembers the Registration link. */
  const savedLink = (): void => {
    const saved = new Map([
      ["teambalance.registrationSheet", "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit"],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  };

  /**
   * Google answers the sheet; GitHub accepts every write, and each write's
   * document is kept so a test can see what the pool became.
   */
  const sheetAndGithub = (signedUp: Array<[number | null, string]>, writes: Db[] = []) =>
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("docs.google.com")) return Promise.resolve(sheetReply(signedUp));
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { content: string };
        const bytes = Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0));
        writes.push(JSON.parse(new TextDecoder().decode(bytes)) as Db);
        return Promise.resolve(okJson({ content: { sha: `sha${String(writes.length + 1)}` } }));
      }
      return Promise.resolve(okJson({}));
    });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const ticked = (root: HTMLElement): string[] =>
    [...root.querySelectorAll('.prow[aria-pressed="true"] .nm')].map((n) => n.textContent ?? "");

  it("ticks who signed up, moves reserves up, and adds a stranger to the pool", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");

    const signedUp: Array<[number | null, string]> = [
      [1, "Andrii"], [2, "Dmytro"], [3, "Kateryna"], [4, "Marta"], [5, "Oleksii"], [6, "Stranger"], [null, "Vika"],
    ];
    const writes: Db[] = [];
    vi.stubGlobal("fetch", sheetAndGithub(signedUp, writes));

    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();

    // Six places plus one reserve is under fourteen, so Vika moves up.
    expect(root.textContent).toContain("7 here");
    expect(root.textContent).toContain("Ticked 7 who signed up.");
    expect(root.textContent).toContain("New in the pool: Stranger (★★★, change in Manage players).");
    expect(root.textContent).toContain("Moved up from reserve: Vika.");
    expect(ticked(root)).toContain("Stranger");
    // Stored the way a manual add is: one ordinary write, at the paste default.
    expect(writes).toHaveLength(1);
    const added = writes[0]!.players.find((p) => p.name === "Stranger")!;
    expect(added).toEqual({ id: "stranger", name: "Stranger", active: true, seedRating: 1500 });
  });

  it("fills all fourteen places when an unknown name is among them, so the next reserve is not dropped", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");

    // 11 pool players + 2 newcomers booked, then reserves: the 14th is Res One.
    const signedUp: Array<[number | null, string]> = [
      ...NAMES.slice(0, 6).map((n, i): [number, string] => [i + 1, n]),
      [7, "New Face"],
      ...NAMES.slice(6).map((n, i): [number, string] => [i + 8, n]),
      [13, "Another Face"],
      [null, "Res One"],
      [null, "Res Two"],
    ];
    vi.stubGlobal("fetch", sheetAndGithub(signedUp));
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();

    expect(root.textContent).toContain("14 here");
    expect(ticked(root)).toHaveLength(14);
    expect(ticked(root)).toEqual(expect.arrayContaining(["New Face", "Another Face", "Res One"]));
    expect(ticked(root)).not.toContain("Res Two");
    expect(root.textContent).toContain("Moved up from reserve: Res One.");
    expect(root.textContent).toContain("Still on reserve: Res Two.");
  });

  it("makes an inactive player who signed up active again, and ticks them", async () => {
    const db = dbWithPool();
    Object.assign(db.players.find((p) => p.id === "vika")!, { active: false, name: "Vika R." });
    const store = await openStore(db);
    const root = mount(store);
    await click(root, "Start a session");

    const writes: Db[] = [];
    vi.stubGlobal("fetch", sheetAndGithub([[1, "Andrii"], [2, "vika r."]], writes));
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();

    expect(ticked(root)).toEqual(expect.arrayContaining(["Andrii", "Vika R."]));
    // One full stop, not "Vika R..".
    const lines = [...root.querySelectorAll(".import > .muted > div")].map((n) => n.textContent);
    expect(lines).toContain("Active again: Vika R.");
    expect(store.snapshot().players.find((p) => p.id === "vika")!.active).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.players).toHaveLength(NAMES.length);
  });

  it("adds nobody twice when the sheet is read again", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");

    const writes: Db[] = [];
    vi.stubGlobal("fetch", sheetAndGithub([[1, "Andrii"], [2, "Paweł Nowak"], [3, "pawel  nowak"]], writes));
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();
    await click(root, "Tick who signed up");
    await settle();

    expect(writes).toHaveLength(1);
    expect(store.snapshot().players.filter((p) => p.name.startsWith("Pa"))).toHaveLength(1);
    expect(root.textContent).toContain("2 here");
    expect(root.textContent).not.toContain("New in the pool");
  });

  it("adds a near-duplicate name but asks whether it is the same person", async () => {
    const db = dbWithPool();
    db.players.push({ id: "pawel", name: "Paweł Kowalski", active: true, seedRating: 1650 });
    const store = await openStore(db);
    const root = mount(store);
    await click(root, "Start a session");

    vi.stubGlobal("fetch", sheetAndGithub([[1, "Andrii"], [2, "Pawel K."]]));
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();

    expect(ticked(root)).toEqual(expect.arrayContaining(["Andrii", "Pawel K."]));
    expect(root.textContent).toContain("New: Pawel K. (★★★) — same person as Paweł Kowalski? Rename or delete in Manage players.");
    expect(root.textContent).not.toContain("New in the pool");
  });

  it("keeps a newcomer on the phone, ticked and marked unsynced, when GitHub cannot store it", async () => {
    const store = await openStore(dbWithPool());
    const root = mount(store);
    await click(root, "Start a session");

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) =>
        url.includes("docs.google.com")
          ? Promise.resolve(sheetReply([[1, "Andrii"], [2, "Stranger"]]))
          : init?.method === "PUT"
            ? Promise.resolve({ status: 500, ok: false, json: async () => ({}) } as Response)
            : Promise.resolve(okJson({})),
      ),
    );
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");
    await settle();

    // Exactly what a manual add does offline (ADR 0005).
    expect(ticked(root)).toEqual(["Andrii", "Stranger"]);
    expect(root.textContent).toContain("New in the pool: Stranger");
    expect(root.textContent).toContain("Not synced yet — 1 change kept on this phone");
    expect(store.unsynced).toBe(1);
  });

  it("ticks by itself on Start once the link is saved in this browser", async () => {
    savedLink();
    const root = mount(await openStore(dbWithPool()));
    const fetchMock = vi.fn().mockResolvedValue(sheetReply([[1, "Andrii"], [2, "Dmytro"], [3, "Kateryna"]]));
    vi.stubGlobal("fetch", fetchMock);

    await click(root, "Start a session");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("3 here");
    expect(root.textContent).toContain("Ticked 3 who signed up.");
  });

  it("starts from the whole pool, without reading anything, when no link is saved", async () => {
    const root = mount(await openStore(dbWithPool()));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await click(root, "Start a session");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain("who signed up.");
  });

  it("keeps the whole pool ticked and says why when the saved link fails", async () => {
    savedLink();
    const root = mount(await openStore(dbWithPool()));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await click(root, "Start a session");
    const whole = root.textContent?.match(/(\d+) here/)?.[1];
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.textContent?.match(/(\d+) here/)?.[1]).toBe(whole);
    expect(root.textContent).toContain("Could not reach Google Sheets.");
    expect(root.querySelector('input[aria-label="Registration sheet link"]')).not.toBeNull();
  });

  it("reports a bad link without touching attendance", async () => {
    const root = mount(await openStore(dbWithPool()));
    await click(root, "Start a session");
    const before = root.textContent?.match(/(\d+) here/)?.[1];

    const input = root.querySelector<HTMLInputElement>('input[aria-label="Registration sheet link"]')!;
    input.value = "not a link";
    input.dispatchEvent(new Event("input"));
    await click(root, "Tick who signed up");

    expect(root.textContent).toContain("does not look like a Google Sheets link");
    expect(root.textContent?.match(/(\d+) here/)?.[1]).toBe(before);
  });
});

