import { describe, expect, it } from "vitest";
import { firstRow, mustExist, mustSucceed, orNull } from "./must-exist";

describe("mustExist", () => {
  it("hands back what is there, falsy values included", () => {
    expect(mustExist(0, "a count")).toBe(0);
    expect(mustExist("", "a name")).toBe("");
    expect(mustExist(false, "an answer")).toBe(false);
  });

  it("names what is missing", () => {
    expect(() => mustExist(undefined, "the saved order")).toThrow("Expected the saved order");
    expect(() => mustExist(null, "the saved order")).toThrow("Expected the saved order");
  });
});

describe("firstRow", () => {
  it("reads the first row and refuses an empty answer", () => {
    expect(firstRow([{ n: 2 }], "the count").n).toBe(2);
    expect(() => firstRow([], "the count")).toThrow("Expected the count");
  });
});

describe("mustSucceed", () => {
  it("passes over a step that was done and stops on one that was not", () => {
    expect(() => mustSucceed(true, "the link to move")).not.toThrow();
    expect(() => mustSucceed(false, "the link to move")).toThrow("Expected the link to move");
  });
});

describe("orNull", () => {
  it("answers null only for what is absent", () => {
    expect(orNull(undefined)).toBeNull();
    expect(orNull(0)).toBe(0);
    expect(orNull({ level: "rescue" })).toEqual({ level: "rescue" });
  });
});
