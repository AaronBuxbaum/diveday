import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/day/new-check.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "departureOffset");
const inFunction = (body) => `export function f(trip, startsAt, now, lastSlotOfDay) {\n${body}\n}`;

describe("departureOffset", () => {
  it("refuses an offset added to a departure and compared, the old guard's case", () => {
    expect(
      lint(
        "export const inPast = (trip, now) => new Date(trip.startsAt.getTime() + 60 * 60 * 1000) <= now;",
      ),
    ).toEqual([`${FILE}:1`]);
  });

  it.each([
    [
      "a comparison built from the shared constant",
      "export const ahead = (seat, now) => seat.startsAt.getTime() + DEPARTURE_BUFFER_MS >= now.getTime();",
    ],
    [
      "the clock on the left",
      "export const back = (trip, now) => now.getTime() > trip.endsAt.getTime() + HOUR_MS;",
    ],
    [
      "a raw row's column",
      "export const back = (row, now) => now.getTime() > new Date(row.ends_at).getTime() + HOUR_MS;",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("refuses the check split across lines, at the comparison", () => {
    expect(
      lint(
        inFunction(
          "  const cutoff = new Date(trip.startsAt.getTime() + HOUR_MS);\n  return cutoff <= now;",
        ),
      ),
    ).toEqual([`${FILE}:3`]);
  });

  it("refuses it with statements in between, however many", () => {
    const between = Array.from({ length: 10 }, (_, index) => `  const a${index} = ${index};`).join(
      "\n",
    );
    expect(
      lint(
        inFunction(
          `  const cutoff = new Date(trip.startsAt.getTime() + HOUR_MS);\n${between}\n  if (cutoff.getTime() < nowDate().getTime()) return null;`,
        ),
      ),
    ).toEqual([`${FILE}:13`]);
  });

  it("refuses an offset picked by a condition and compared later", () => {
    expect(
      lint(
        inFunction(
          "  const until = now ? Math.max(1, trip.endsAt.getTime() + DEPARTURE_BUFFER_MS) : 0;\n  return now.getTime() < until;",
        ),
      ),
    ).toEqual([`${FILE}:3`]);
  });

  it.each([
    [
      "a second spelling of the buffer under a docstring that cites the rule",
      "/**\n * The standing late-arrival buffer: a boat that left at 7:00 is not in the past at 7:05.\n */\nexport const DEPARTURE_BUFFER_MS = 60 * 60 * 1000;",
      4,
    ],
    ["a second spelling under any name", "const COUNTER_DEPARTED_BUFFER_MS = HOUR_MS;", 1],
  ])("refuses %s", (_name, body, line) => {
    expect(lint(body)).toEqual([`${FILE}:${line}`]);
  });

  it("names the questions in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]:
        "export const back = (trip, now) => now.getTime() > trip.endsAt.getTime() + HOUR_MS;\n",
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "departureOffset");
    expect(refusal?.message).toMatch(/hasSailed\(startsAt, now\).*hasReturned\(endsAt, now\)/s);
  });

  it.each([
    ["the shared predicate", "export const inPast = (trip, now) => hasSailed(trip.startsAt, now);"],
    [
      "construction, however much arithmetic it does",
      "export const at = (startsAt, offset, trip, index, step) => [new Date(startsAt.getTime() + offset.minutesFromDeparture * 60_000), new Date(trip.startsAt.getTime() + index * step)];",
    ],
    [
      "an arrow's => that is not a comparison",
      "export const stamps = (trips, gap) => trips.map((trip) => new Date(trip.endsAt.getTime() + gap));",
    ],
    [
      "a derived date compared against something other than now",
      inFunction(
        '  const endsAt = new Date(startsAt.getTime() + 12 * 60 * 60 * 1000);\n  if (endsAt < lastSlotOfDay) return "overflows";',
      ),
    ],
    [
      "an offset that asks a different question and says so",
      "export const due = (input, now) =>\n  // biome-ignore lint/plugin/departureOffset: the recap's own clock, not this rule\n  now.getTime() > input.endsAt.getTime() + RECAP_DELAY_MS;",
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/lib/trips/departure-clock.ts",
    "src/db/seed/day.ts",
    "src/db/demo/demo-refresh.ts",
    "src/features/day/x.test.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint(
        "export const DEPARTURE_BUFFER_MS = 1;\nexport const back = (trip, now) => now.getTime() > trip.endsAt.getTime() + 1;",
        file,
      ),
    ).toEqual([]);
  });
});
