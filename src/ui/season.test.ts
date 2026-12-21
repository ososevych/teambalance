import { describe, expect, it } from "vitest";
import { isChristmasSeason, resolveSeason, teamNames } from "./season.js";
import seasonSrc from "./season.ts?raw";

describe("isChristmasSeason", () => {
  it("starts on December 15 and ends on January 15 inclusive", () => {
    expect(isChristmasSeason(new Date(2026, 11, 14, 23, 59))).toBe(false);
    expect(isChristmasSeason(new Date(2026, 11, 15, 0, 0))).toBe(true);
    expect(isChristmasSeason(new Date(2026, 11, 25, 12, 0))).toBe(true);
    expect(isChristmasSeason(new Date(2026, 11, 31, 23, 59))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 1, 0, 0))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 15, 23, 59))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 16, 0, 0))).toBe(false);
    expect(isChristmasSeason(new Date(2026, 6, 4, 12, 0))).toBe(false);
  });
});

describe("resolveSeason", () => {
  const summer = new Date(2026, 6, 4);
  const christmas = new Date(2026, 11, 21);

  it("uses the calendar date when no override is present", () => {
    expect(resolveSeason("", summer)).toBe("normal");
    expect(resolveSeason("", christmas)).toBe("christmas");
    expect(resolveSeason("?view=sessions", christmas)).toBe("christmas");
  });

  it("allows ?theme=christmas and ?theme=normal overrides for previewing", () => {
    expect(resolveSeason("?theme=christmas", summer)).toBe("christmas");
    expect(resolveSeason("?theme=normal", christmas)).toBe("normal");
    expect(resolveSeason("?theme=unknown", summer)).toBe("normal");
  });
});

describe("teamNames", () => {
  it("renames Gold and Navy to Santas and Elves during Christmas", () => {
    expect(teamNames("normal")).toEqual(["Gold", "Navy"]);
    expect(teamNames("christmas")).toEqual(["Santas", "Elves"]);
  });
});

describe("credential boundary", () => {
  it("never touches localStorage", () => {
    const code = seasonSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(code).not.toContain("localStorage");
  });
});
