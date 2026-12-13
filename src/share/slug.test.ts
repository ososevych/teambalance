import { describe, expect, it } from "vitest";
import { slugOf, slugsFor } from "./slug.js";

describe("slugOf", () => {
  it("is the session's date", () => {
    expect(slugOf("2026-12-13T10:10:45.096Z", new Set())).toBe("2026-12-13");
  });

  it("suffixes a second session on the same afternoon", () => {
    const taken = new Set(["2026-12-13"]);
    expect(slugOf("2026-12-13T14:02:11.000Z", taken)).toBe("2026-12-13-2");
  });

  it("keeps counting past the second collision", () => {
    const taken = new Set(["2026-12-13", "2026-12-13-2", "2026-12-13-3"]);
    expect(slugOf("2026-12-13T16:00:00.000Z", taken)).toBe("2026-12-13-4");
  });

  it("falls back to a URL-safe name for an id that is not a timestamp", () => {
    // Only reachable from a hand-edited data file, but the result still has to
    // be a filename and a URL rather than something that breaks the build.
    const slug = slugOf("hand/edited id!", new Set());
    expect(slug).toBe("handeditedid");
    expect(slug).not.toMatch(/[^\w-]/);
  });
});

describe("slugsFor", () => {
  const ids = (list: string[]) => list.map((id) => ({ id }));

  it("gives every session a slug, keyed by id", () => {
    const slugs = slugsFor(ids(["2026-11-29T09:49:25.984Z", "2026-12-06T09:52:05.124Z"]));
    expect(slugs.get("2026-11-29T09:49:25.984Z")).toBe("2026-11-29");
    expect(slugs.get("2026-12-06T09:52:05.124Z")).toBe("2026-12-06");
  });

  it("never issues the same slug twice", () => {
    const slugs = slugsFor(
      ids(["2026-12-13T10:00:00.000Z", "2026-12-13T14:00:00.000Z", "2026-12-13T18:00:00.000Z"]),
    );
    expect(new Set(slugs.values()).size).toBe(3);
    expect([...slugs.values()]).toEqual(["2026-12-13", "2026-12-13-2", "2026-12-13-3"]);
  });

  it("gives the bare date to the earlier of two sessions on one day", () => {
    // Fed in log order, so the morning practice run takes the plain slug and
    // the afternoon's real session takes the suffix. Reversing the input would
    // silently swap two already-shared links.
    const slugs = slugsFor(ids(["2026-12-13T10:00:00.000Z", "2026-12-13T14:00:00.000Z"]));
    expect(slugs.get("2026-12-13T10:00:00.000Z")).toBe("2026-12-13");
  });

  it("does not renumber a later session when an earlier one is deleted", () => {
    // The whole reason the slug comes from the id rather than from a counter:
    // a link already pasted into a group chat has to keep working.
    const before = slugsFor(ids(["2026-11-29T09:00:00.000Z", "2026-12-13T10:00:00.000Z"]));
    const after = slugsFor(ids(["2026-12-13T10:00:00.000Z"]));
    expect(after.get("2026-12-13T10:00:00.000Z")).toBe(
      before.get("2026-12-13T10:00:00.000Z"),
    );
  });
});
