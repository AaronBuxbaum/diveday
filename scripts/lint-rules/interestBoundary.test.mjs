import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const SEAT_PATH = [
  "src/db/bookings/bookings/book.ts",
  "src/features/bookings/seat-diver.ts",
  "src/db/bookings/seat-locks.ts",
  "src/db/trips/trips-queries.ts",
  "src/db/boarding/readiness/load.ts",
  "src/lib/bookings/trip-admission.ts",
  "src/lib/boarding/readiness/calculate.ts",
];

describe("interestBoundary", () => {
  it.each([
    ["an interest module", 'import { openInterest } from "@/db/bookings/interests";\n'],
    ["an interest-* module", 'import { offer } from "@/db/bookings/interest-offers";\n'],
    ["a type-only import", 'import type { Ask } from "@/lib/bookings/interests";\n'],
    ["a dynamic import", 'export const load = () => import("@/db/bookings/interests");\n'],
    [
      "the interests table",
      'import { interests } from "@/db/schema";\nexport const t = interests;\n',
    ],
    [
      "the scope enum",
      'import { interestScope } from "@/db/schema";\nexport const t = interestScope;\n',
    ],
  ])("refuses %s on every file of the seat's path", (_name, source) => {
    const seen = refusals(
      Object.fromEntries(SEAT_PATH.map((file) => [file, source])),
      "interestBoundary",
    );
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual(
      [...SEAT_PATH].sort(),
    );
  });

  it("leaves the interest modules, other readers and the path's tests alone", () => {
    const source = 'import { interests } from "@/db/schema";\nexport const t = interests;\n';
    expect(
      refusals(
        {
          "src/db/bookings/interests.ts": source,
          "src/db/trips/trip-page.ts": source,
          "src/db/bookings/bookings/book.test.ts": source,
        },
        "interestBoundary",
      ),
    ).toEqual([]);
  });

  it("leaves a word that only contains interest alone", () => {
    expect(
      refusals(
        { "src/db/bookings/seat-locks.ts": "export const interestingSeats = 3;\n" },
        "interestBoundary",
      ),
    ).toEqual([]);
  });
});
