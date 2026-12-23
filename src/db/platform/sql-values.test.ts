import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asBoolean,
  asCalendarDate,
  asDecimal,
  asInstant,
  asInteger,
  asJson,
  asOneOf,
  asText,
  jsonInstant,
} from "./sql-values";

const NOON = new Date("2026-06-01T12:00:00Z");

describe("a decoder reads what either driver returns", () => {
  it.each([
    ["an int4", asInteger, 12, 12],
    ["an int8 as text", asInteger, "12", 12],
    ["an int8 as a bigint", asInteger, 12n, 12],
    ["a negative sum as text", asInteger, "-450", -450],
    ["a float8", asDecimal, 1.5, 1.5],
    ["a numeric as text", asDecimal, "90.0000000000000000", 90],
    ["a small float as text", asDecimal, "1e-7", 1e-7],
    ["a bool", asBoolean, false, false],
    ["a bool as text", asBoolean, "f", false],
    ["a true bool as text", asBoolean, "t", true],
    ["text", asText, "", ""],
    ["a timestamptz as text", asInstant, "2026-06-01 12:00:00+00", NOON],
    ["one in another session zone", asInstant, "2026-06-01 17:30:00.000+05:30", NOON],
    ["one written by JSON", asInstant, "2026-06-01T12:00:00+00:00", NOON],
    ["a Date", asInstant, NOON, NOON],
    ["a date as text", asCalendarDate, "2026-06-01", "2026-06-01"],
    ["a listed code", asOneOf(["order", "seat"]), "seat", "seat"],
  ])("%s", (_name, decode, driverValue, value) => {
    expect(decode(driverValue)).toEqual(value);
  });

  it("json, parsed by the driver or still text", () => {
    const decode = asJson(z.array(z.object({ at: jsonInstant })));
    const days = [{ at: "2026-06-01T12:00:00+00:00" }];
    expect(decode(days)).toEqual([{ at: NOON }]);
    expect(decode(JSON.stringify(days))).toEqual([{ at: NOON }]);
  });
});

describe("a decoder throws on a value it cannot read", () => {
  it.each([
    ["integer: nothing", asInteger, ""],
    ["integer: a word", asInteger, "many"],
    ["integer: a fraction", asInteger, "1.5"],
    ["integer: past what a number holds", asInteger, "9007199254740992"],
    ["integer: a boolean", asInteger, true],
    ["decimal: nothing", asDecimal, ""],
    ["decimal: NaN", asDecimal, "NaN"],
    ["decimal: infinity", asDecimal, "Infinity"],
    ["boolean: a number", asBoolean, 1],
    ["boolean: nothing", asBoolean, ""],
    ["text: a number", asText, 12],
    ["instant: a timestamp with no zone", asInstant, "2026-06-01 12:00:00"],
    ["instant: a date", asInstant, "2026-06-01"],
    ["instant: infinity", asInstant, "infinity"],
    ["instant: an invalid Date", asInstant, new Date(Number.NaN)],
    ["calendar date: a day that does not exist", asCalendarDate, "2026-02-30"],
    ["calendar date: a timestamp", asCalendarDate, "2026-06-01 12:00:00+00"],
    ["code: off the list", asOneOf(["order", "seat"]), "refund"],
    ["json: the wrong shape", asJson(z.array(z.string())), { a: 1 }],
    ["json: an instant that is not one", asJson(jsonInstant), '"soon"'],
  ])("%s", (_name, decode, driverValue) => {
    expect(() => decode(driverValue)).toThrow();
  });

  it("names the kind of value, never the value", () => {
    expect(() => asInteger("diver@example.com")).toThrow(
      "A raw SQL value is not a whole number: the driver returned a string",
    );
  });
});
