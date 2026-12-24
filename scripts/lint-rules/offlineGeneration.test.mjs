import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/boarding/no-show.ts";
const lint = (set, file = FILE) =>
  refusals(
    {
      [file]: `import { bookings } from "@/db/schema";\nexport const f = (tx, next) => tx.update(bookings).set(${set});\n`,
    },
    "offlineGeneration",
  );
const SEAT = "{ offlineAssignmentGeneration: next }";

describe("offlineGeneration", () => {
  it.each([
    ["a seat's number", SEAT],
    ["a meeting's number", "{ offlineMeetingGeneration: next }"],
    ["a number beside other columns", '{ status: "booked", offlineAssignmentGeneration: next }'],
  ])("refuses %s set by hand", (_name, set) => {
    expect(lint(set)).toEqual([`${FILE}:2`]);
  });

  it("leaves other columns alone", () => {
    expect(lint('{ status: "booked" }')).toEqual([]);
  });

  it.each(["src/db/boarding/offline-generation.ts", "src/features/boarding/no-show.test.ts"])(
    "leaves %s alone",
    (file) => {
      expect(lint(SEAT, file)).toEqual([]);
    },
  );
});
