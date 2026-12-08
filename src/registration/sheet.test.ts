import { describe, expect, it } from "vitest";
import { expectedPlayers, gvizUrl, matchNames, nextRegistration, parseGviz, planSignUps, sheetIdOf, type Row } from "./sheet.js";
import type { Player } from "../core/types.js";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg";

/** Shaped like the real Sign-up tab as gviz returns it: past Sundays hidden,
 *  date headings and "Reserve N" labels already dropped to null by typing. */
const cell = (v: unknown) => (v === null ? null : { v, ...(typeof v === "number" ? { f: String(v) } : {}) });
const gviz = (rows: unknown[][]): string =>
  "/*O_o*/\ngoogle.visualization.Query.setResponse(" +
  JSON.stringify({
    version: "0.6",
    status: "ok",
    table: { cols: [], rows: rows.map((r) => ({ c: r.map(cell) })) },
  }) +
  ");";

const SHEET = gviz([
  [null, "Cash / BLIK", "MultiSport"],
  [10, "35,00 PLN", "15,00 PLN"],
  [null, null, "PNH link:"],
  [null, "Player", "Pay by"],
  [1, "Maria Sz.", "MultiSport"],
  [2, "Denis B.", "MultiSport"],
  [3, "Cheba ", "MultiSport"],
  [4, "New Face", "Cash/BLIK"],
  [5, null, null],
  [null, "Alex Y.", "MultiSport"],
  [null, null, "PNH link:"],
  [null, "Player", "Pay by"],
  [1, "Someone Next Week", "MultiSport"],
]);

const player = (id: string, name: string): Player => ({ id, name, active: true, seedRating: 1500 });
const POOL = [player("maria", "Maria Sz."), player("denis", "Denis B."), player("cheba", "Cheba"), player("alex", "Alex Y.")];

describe("the sheet link", () => {
  it("takes the id from a pasted link, with or without a tab anchor", () => {
    expect(sheetIdOf(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=0#gid=0`)).toBe(ID);
    expect(sheetIdOf(`  https://docs.google.com/spreadsheets/d/${ID}  `)).toBe(ID);
  });

  it("accepts a bare id and rejects anything else", () => {
    expect(sheetIdOf(ID)).toBe(ID);
    expect(sheetIdOf("https://example.com/not-a-sheet")).toBeNull();
    expect(sheetIdOf("")).toBeNull();
  });

  it("asks only for columns A:C of the Sign-up tab, never balances or links", () => {
    const url = new URL(gvizUrl(ID));
    expect(url.searchParams.get("sheet")).toBe("Sign-up");
    expect(url.searchParams.get("range")).toBe("A:C");
  });
});

describe("reading the next Sunday", () => {
  it("takes the first visible block only", () => {
    const reg = nextRegistration(parseGviz(SHEET))!;
    expect(reg.booked).toEqual(["Maria Sz.", "Denis B.", "Cheba", "New Face"]);
    expect(reg.booked).not.toContain("Someone Next Week");
  });

  it("treats a named row without a place as a reserve", () => {
    expect(nextRegistration(parseGviz(SHEET))!.reserves).toEqual(["Alex Y."]);
  });

  it("returns nothing when there is no sign-up block", () => {
    const rows: Row[] = [["1", "x", "y"]];
    expect(nextRegistration(rows)).toBeNull();
  });

  it("explains a refused read instead of failing silently", () => {
    const refused = "/*O_o*/\ngoogle.visualization.Query.setResponse({\"status\":\"error\",\"errors\":[{\"detailed_message\":\"Invalid sheet\"}]});";
    expect(() => parseGviz(refused)).toThrow(/Invalid sheet/);
    expect(() => parseGviz("<html>sign in</html>")).toThrow(/shared by link/);
  });
});

describe("matching names to the pool", () => {
  it("forgives spacing, case and diacritics, and nothing else", () => {
    const { ids, unknown } = matchNames(["maria sz.", "Cheba ", "Denis  B.", "Denis B"], POOL);
    expect(ids).toEqual(["maria", "cheba", "denis"]);
    expect(unknown).toEqual(["Denis B"]);
  });

  it("does not tick a player twice when signed up twice", () => {
    expect(matchNames(["Alex Y.", "Alex Y."], POOL).ids).toEqual(["alex"]);
  });

  it("matches a name typed without its Polish letters", () => {
    const pool = [...POOL, player("pawel", "Paweł Kowalski")];
    expect(matchNames(["Pawel Kowalski", "PAWEŁ  kowalski"], pool)).toEqual({ ids: ["pawel"], unknown: [] });
  });
});

describe("what an import needs from the pool", () => {
  it("plans to add newcomers and reactivate returning players", () => {
    const pool = [...POOL, { ...player("ola", "Ola"), active: false }];
    const plan = planSignUps(["Maria Sz.", "ola", "Stranger"], pool);
    expect(plan.returning.map((p) => p.id)).toEqual(["ola"]);
    expect(plan.newcomers).toEqual([{ name: "Stranger", lookalike: null }]);
  });

  it("flags a newcomer who may be a pool player under another spelling", () => {
    const pool = [...POOL, player("pawel", "Paweł Kowalski")];
    expect(planSignUps(["Pawel K."], pool).newcomers).toEqual([{ name: "Pawel K.", lookalike: "Paweł Kowalski" }]);
  });

  it("does not flag a lookalike who signed up too, as they are two people", () => {
    const pool = [...POOL, player("pawel", "Paweł Kowalski")];
    expect(planSignUps(["Paweł Kowalski", "Pawel K."], pool).newcomers).toEqual([{ name: "Pawel K.", lookalike: null }]);
  });

  it("plans nothing once everyone is in the pool and active", () => {
    expect(planSignUps(["Maria Sz.", "cheba"], POOL)).toEqual({ returning: [], newcomers: [] });
  });
});

describe("the first fourteen play", () => {
  const names = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1)}`);

  it("moves reserves up when fewer than fourteen are booked", () => {
    const { playing, waiting } = expectedPlayers({ booked: names(13, "b"), reserves: ["r1", "r2"] });
    expect(playing).toHaveLength(14);
    expect(playing[13]).toBe("r1");
    expect(waiting).toEqual(["r2"]);
  });

  it("caps at fourteen in sign-up order, places before reserves", () => {
    const { playing, waiting } = expectedPlayers({ booked: names(15, "b"), reserves: ["r1"] });
    expect(playing).toEqual(names(14, "b"));
    expect(waiting).toEqual(["b15", "r1"]);
  });

  it("gives someone signed up twice one place, so the next reserve moves up", () => {
    const { playing, waiting } = expectedPlayers({ booked: [...names(13, "b"), "Paweł"], reserves: ["pawel", "r1", "r2"] });
    expect(playing).toHaveLength(14);
    expect(playing.at(-1)).toBe("Paweł");
    expect(waiting).toEqual(["r1", "r2"]);
    const late = expectedPlayers({ booked: [...names(12, "b"), "Paweł"], reserves: ["pawel", "r1", "r2"] });
    expect(late.playing.at(-1)).toBe("r1");
  });

  it("ticks everyone when the session is not full", () => {
    expect(expectedPlayers({ booked: names(10, "b"), reserves: [] })).toEqual({ playing: names(10, "b"), waiting: [] });
  });
});

