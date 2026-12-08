import { describe, expect, it } from "vitest";
import { editDistance, lookalikeOf, nameKey, playerNamed } from "./names.js";

describe("the same name, spelled on another keyboard", () => {
  it("ignores diacritics, including the ones that are their own letter", () => {
    expect(nameKey("Paweł")).toBe(nameKey("Pawel"));
    expect(nameKey("Łukasz Żółć")).toBe("lukasz zolc");
    expect(nameKey("Małgorzata Śliwińska")).toBe(nameKey("Malgorzata Sliwinska"));
  });

  it("ignores case and repeated or surrounding spaces", () => {
    expect(nameKey("  DENIS   b. ")).toBe("denis b.");
  });

  it("still tells apart names that differ in anything else", () => {
    expect(nameKey("Denis B.")).not.toBe(nameKey("Denis B"));
    expect(nameKey("Pawel K.")).not.toBe(nameKey("Paweł Kowalski"));
  });

  it("prefers the active player when the pool already holds two with one name", () => {
    const pool = [
      { id: "a", name: "Ola", active: false },
      { id: "b", name: "Óla", active: true },
    ];
    expect(playerNamed(pool, "ola")?.id).toBe("b");
    expect(playerNamed(pool, "Ala")).toBeUndefined();
  });
});

describe("names worth asking about", () => {
  it("measures edit distance", () => {
    expect(editDistance("kasia", "kasai")).toBe(2);
    expect(editDistance("anna", "anna")).toBe(0);
    expect(editDistance("a", "abcdef", 2)).toBe(3);
  });

  it("flags the same first word, or two edits apart", () => {
    expect(lookalikeOf("Pawel K.", ["Andrii", "Paweł Kowalski"])).toBe("Paweł Kowalski");
    expect(lookalikeOf("Katerina", ["Kateryna"])).toBe("Kateryna");
  });

  it("leaves clearly different names alone", () => {
    expect(lookalikeOf("Stranger", ["Andrii", "Paweł Kowalski", "Kateryna"])).toBeNull();
  });
});
