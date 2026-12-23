import { describe, expect, expectTypeOf, it } from "vitest";
import { isOneOf } from "./is-one-of";
import { entriesOf, keysOf, recordFrom } from "./typed-record";
import { fieldOf, isRecord } from "./unknown-value";

describe("isOneOf", () => {
  it("narrows to the known values and refuses anything else", () => {
    const value: unknown = "boat";
    if (!isOneOf(["boat", "shore"], value)) throw new Error("boat is known");
    expectTypeOf(value).toEqualTypeOf<"boat" | "shore">();
    for (const other of ["pool", "Boat", "toString", null, undefined, 0, ["boat"]]) {
      expect(isOneOf(["boat", "shore"], other)).toBe(false);
    }
  });
});

describe("typed records", () => {
  const record = { boat: 1, shore: "two" };

  it("keeps the key and value types", () => {
    expect(keysOf(record)).toEqual(["boat", "shore"]);
    expectTypeOf(keysOf(record)).toEqualTypeOf<("boat" | "shore")[]>();
    expect(entriesOf(record)).toEqual([
      ["boat", 1],
      ["shore", "two"],
    ]);
    expectTypeOf(entriesOf(record)).toEqualTypeOf<(["boat", number] | ["shore", string])[]>();
  });

  it("builds one value for every key", () => {
    const lengths = recordFrom(["boat", "shore"], (key) => key.length);
    expect(lengths).toEqual({ boat: 4, shore: 5 });
    expectTypeOf(lengths).toEqualTypeOf<Record<"boat" | "shore", number>>();
  });
});

describe("unknown values", () => {
  it("reads a field only from an object", () => {
    expect(fieldOf({ code: "23505" }, "code")).toBe("23505");
    expect(fieldOf(Object.assign(new Error("x"), { code: "E" }), "code")).toBe("E");
    for (const value of [null, undefined, "code", 5]) {
      expect(fieldOf(value, "code")).toBeUndefined();
      expect(isRecord(value)).toBe(false);
    }
  });
});
