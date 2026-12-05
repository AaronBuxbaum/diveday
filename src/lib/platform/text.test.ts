import { describe, expect, it } from "vitest";
import { trimmedOrNull, utf8ByteLength } from "./text";

describe("trimmedOrNull", () => {
  it("trims, and reads blank or missing as null", () => {
    expect(trimmedOrNull("  Reef  ")).toBe("Reef");
    expect(trimmedOrNull("   ")).toBeNull();
    expect(trimmedOrNull(undefined)).toBeNull();
    expect(trimmedOrNull(null)).toBeNull();
  });
});

describe("utf8ByteLength", () => {
  it("counts bytes, not characters", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("🐠")).toBe(4);
  });
});
