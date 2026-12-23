import { describe, expect, it } from "vitest";
import { instance, instances, record, text } from "./narrow";

describe("narrowing a value a test read", () => {
  it("hands back the same value when it is what the test says", () => {
    const form = new FormData();
    const row = { id: "trip-1" };
    expect(instance(form, FormData)).toBe(form);
    expect(instances(new Set([form]), FormData)).toEqual([form]);
    expect(text("Reef")).toBe("Reef");
    expect(record(row)).toBe(row);
  });

  it("fails the test, naming what it found, when it is not", () => {
    expect(() => instance(null, FormData)).toThrow("expected a FormData, found null");
    expect(() => instance(new Date(0), FormData)).toThrow("expected a FormData, found Date");
    expect(() => instances([new FormData(), "x"], FormData)).toThrow("found x");
    expect(() => text(undefined)).toThrow("expected text, found undefined");
    expect(() => record([])).toThrow("expected an object, found Array");
    expect(() => record(null)).toThrow("expected an object, found null");
  });
});
