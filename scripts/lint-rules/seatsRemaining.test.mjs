import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/lib/public-site/structured-data.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "seatsRemaining");

describe("seatsRemaining", () => {
  it.each([
    ["a bare subtraction", "export const left = (trip) => trip.capacity - trip.booked;"],
    ["a clamped one", "export const left = (t) => Math.max(0, t.capacity - t.booked);"],
    ["one read through a member", "export const left = (x) => x.trip.capacity - x.trip.booked;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    ["the shared count", "export const left = (trip) => spotsRemaining(trip);"],
    ["another capacity", "export const spare = (a, b) => a.capacity - b.capacity;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the one home of the subtraction alone", () => {
    const body = "export const left = (trip) => trip.capacity - trip.booked;";
    expect(lint(body, "src/lib/trips/trips.ts")).toEqual([]);
  });

  it("runs without erroring", () => {
    expect(lintFixtures({ [FILE]: "export const a = 1;\n" }).errored).toEqual([]);
  });
});
