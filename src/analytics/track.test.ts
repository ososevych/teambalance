import { beforeEach, describe, expect, it } from "vitest";
import { pageViewOf, type Page } from "./page.js";
import { armTracker, optedOut, track, __resetQueue, type TrackerWindow } from "./track.js";

/** A stand-in for the counter's script, recording what it was handed. */
const fakeWindow = (options: { loaded?: boolean; dnt?: boolean; gpc?: boolean } = {}) => {
  const sent: Array<{ path: string; title: string }> = [];
  const listeners: Array<() => void> = [];
  const win: TrackerWindow = {
    navigator: {
      doNotTrack: options.dnt === true ? "1" : null,
      globalPrivacyControl: options.gpc === true,
    },
    document: {
      querySelector: () =>
        ({
          addEventListener: (_: string, handler: () => void) => listeners.push(handler),
        }) as unknown as Element,
    } as unknown as Pick<Document, "querySelector">,
  };
  if (options.loaded !== false) {
    win.goatcounter = { count: (vars) => sent.push({ path: vars.path, title: vars.title }) };
  }
  /** Pretend the async script has just arrived. */
  const load = (): void => {
    win.goatcounter = { count: (vars) => sent.push({ path: vars.path, title: vars.title }) };
    for (const handler of listeners) handler();
  };
  return { win, sent, load };
};

beforeEach(() => {
  __resetQueue();
});

describe("naming a page", () => {
  it("names each view in the site's own words", () => {
    expect(pageViewOf({ kind: "pool" })).toEqual({ path: "/pool", title: "The pool" });
    expect(pageViewOf({ kind: "sessions" })).toEqual({ path: "/sessions", title: "Sessions" });
    expect(pageViewOf({ kind: "about" })).toEqual({ path: "/about", title: "How it works" });
  });

  it("records which profile was opened, by id", () => {
    expect(pageViewOf({ kind: "player", id: "cheba", name: "Cheba" })).toEqual({
      path: "/player/cheba",
      title: "Cheba",
    });
  });

  it("names a session by its share slug, so it matches the link that was pasted", () => {
    expect(
      pageViewOf({ kind: "session", slug: "2026-12-13", label: "Sunday 13 Dec" }),
    ).toEqual({ path: "/session/2026-12-13", title: "Sunday 13 Dec" });
  });

  it("never emits a query string, however it was reached", () => {
    const pages: Page[] = [
      { kind: "pool" },
      { kind: "sessions" },
      { kind: "about" },
      { kind: "player", id: "cheba", name: "Cheba" },
      { kind: "session", slug: "2026-12-13", label: "Sunday 13 Dec" },
      { kind: "error" },
    ];
    for (const page of pages) {
      const { path } = pageViewOf(page);
      expect(path.startsWith("/")).toBe(true);
      expect(path).not.toContain("?");
      expect(path).not.toContain("&");
    }
  });

  it("keeps a hand-edited id from becoming a second path segment", () => {
    // Only reachable from an edited data file, but a slash here would silently
    // split one player's views across two rows in the counter.
    expect(pageViewOf({ kind: "player", id: "a/b c", name: "x" }).path).toBe("/player/a-b-c");
    expect(pageViewOf({ kind: "player", id: "???", name: "x" }).path).toBe("/player/unknown");
  });
});

describe("sending a page view", () => {
  it("hands the view to the counter", () => {
    const { win, sent } = fakeWindow();
    track({ kind: "player", id: "cheba", name: "Cheba" }, win);
    expect(sent).toEqual([{ path: "/player/cheba", title: "Cheba" }]);
  });

  it("counts every view, not just the first — the page is one document", () => {
    const { win, sent } = fakeWindow();
    track({ kind: "pool" }, win);
    track({ kind: "player", id: "cheba", name: "Cheba" }, win);
    track({ kind: "about" }, win);
    expect(sent.map((view) => view.path)).toEqual(["/pool", "/player/cheba", "/about"]);
  });

  it("queues views asked for before the script arrives, then sends them in order", () => {
    const { win, sent, load } = fakeWindow({ loaded: false });
    track({ kind: "pool" }, win);
    track({ kind: "about" }, win);
    expect(sent, "nothing can be sent yet").toEqual([]);

    armTracker(win);
    load();
    expect(sent.map((view) => view.path)).toEqual(["/pool", "/about"]);
  });

  it("sends nothing twice when the script was already there", () => {
    const { win, sent, load } = fakeWindow();
    armTracker(win);
    track({ kind: "pool" }, win);
    load();
    expect(sent).toHaveLength(1);
  });

  it("does not break the page when the counter never loads", () => {
    const { win, sent } = fakeWindow({ loaded: false });
    expect(() => {
      for (let i = 0; i < 5; i += 1) track({ kind: "pool" }, win);
    }).not.toThrow();
    expect(sent).toEqual([]);
  });

  it("does not grow without limit behind a blocker", () => {
    const { win, sent, load } = fakeWindow({ loaded: false });
    for (let i = 0; i < 60; i += 1) track({ kind: "pool" }, win);
    armTracker(win);
    load();
    expect(sent.length).toBeLessThanOrEqual(20);
  });

  it("stops re-sending a view the counter threw on", () => {
    const sent: string[] = [];
    const win: TrackerWindow = {
      navigator: { doNotTrack: null },
      goatcounter: {
        count: (vars) => {
          sent.push(vars.path);
          throw new Error("blocked");
        },
      },
    };
    expect(() => track({ kind: "pool" }, win)).toThrow();
    // The queue was emptied before sending, so a second call is a new view
    // rather than the first one over again.
    try {
      track({ kind: "about" }, win);
    } catch {
      // expected
    }
    expect(sent).toEqual(["/pool", "/about"]);
  });
});

describe("opting out", () => {
  it("honours Do Not Track", () => {
    const { win, sent } = fakeWindow({ dnt: true });
    expect(optedOut(win)).toBe(true);
    track({ kind: "player", id: "cheba", name: "Cheba" }, win);
    expect(sent).toEqual([]);
  });

  it("honours Global Privacy Control, which replaced it", () => {
    const { win, sent } = fakeWindow({ gpc: true });
    expect(optedOut(win)).toBe(true);
    track({ kind: "pool" }, win);
    expect(sent).toEqual([]);
  });

  it("counts a visitor who has asked for neither", () => {
    const { win, sent } = fakeWindow();
    expect(optedOut(win)).toBe(false);
    track({ kind: "pool" }, win);
    expect(sent).toHaveLength(1);
  });

  it("does not even queue an opted-out view, so it cannot be sent later", () => {
    const { win, sent, load } = fakeWindow({ loaded: false, dnt: true });
    track({ kind: "player", id: "cheba", name: "Cheba" }, win);
    armTracker(win);
    load();
    expect(sent).toEqual([]);
  });
});
