import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const PAGE = "src/app/shop/[shopSlug]/trips/[id]/page.tsx";
const ROSTER = "src/app/shop/[shopSlug]/trips/[id]/_components/TripRosterContent.tsx";
const lint = (body, file = PAGE) => refusals({ [file]: `${body}\n` }, "seatsOnSale");

describe("seatsOnSale", () => {
  it.each([
    ["isFull on the trip", "export const full = (trip) => isFull(trip);"],
    ["isFull on the trip, spaced", "export const full = (trip) => isFull( trip );"],
    [
      "spotsRemaining on the stated capacity",
      "export const left = (trip, n) => spotsRemaining({ capacity: trip.capacity, booked: n });",
    ],
    [
      "a stated capacity under another key",
      "export const s = (trip) => ({ seatcapacity: trip.capacity });",
    ],
    [
      "a stated capacity in arithmetic",
      "export const s = (trip) => ({ capacity: trip.capacity - 2 });",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
    expect(lint(body, ROSTER)).toHaveLength(1);
  });

  it.each([
    ["isFull on the seats on sale", "export const full = (trip) => isFull(seatsOnSale(trip));"],
    ["the sellable capacity", "export const s = (trip) => ({ capacity: trip.sellableCapacity });"],
    [
      "a stated capacity under no capacity key",
      "export const s = (trip) => ({ stated: trip.capacity });",
    ],
    ["isFull on another value", "export const full = (seats) => isFull(seats);"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("reads only the two departure surfaces", () => {
    const body = "export const full = (trip) => isFull(trip);";
    expect(lint(body, "src/app/shop/[shopSlug]/trips/[id]/details/page.tsx")).toEqual([]);
    expect(lint(body, "src/lib/trips/trips.ts")).toEqual([]);
  });

  it("runs without erroring", () => {
    expect(lintFixtures({ [PAGE]: "export const a = 1;\n" }).errored).toEqual([]);
  });
});
