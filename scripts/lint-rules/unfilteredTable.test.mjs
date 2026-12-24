import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const TABLES = [
  "checkoutsOfEitherPurpose",
  "checkoutBookingsOfEitherPurpose",
  "rollCallEventsBothSubjects",
];

const namedRead = (table) =>
  `import { ${table} } from "@/db/schema";\nexport const read = (db) => db.select().from(${table});\n`;

describe("unfilteredTable", () => {
  it.each(TABLES)("refuses a new reader of %s in every layer", (table) => {
    const files = [
      "src/db/trips/new-scan.ts",
      "src/features/trips/new-digest.ts",
      "src/app/s/[shopSlug]/page.tsx",
      "src/lib/records/new.ts",
      "src/components/New.tsx",
    ];
    const seen = refusals(
      Object.fromEntries(files.map((file) => [file, namedRead(table)])),
      "unfilteredTable",
    );
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual([...files].sort());
  });

  it.each([
    [
      "a renamed import",
      'import { rollCallEventsBothSubjects as marks } from "@/db/schema";\nexport const t = marks;\n',
    ],
    [
      "the schema file itself",
      'import { checkoutsOfEitherPurpose } from "@/db/schema/payments";\nexport const t = checkoutsOfEitherPurpose;\n',
    ],
    [
      "the whole schema imported",
      'import * as schema from "@/db/schema";\nexport const t = schema.checkoutsOfEitherPurpose;\n',
    ],
    [
      "a join",
      'import { bookings, checkoutBookingsOfEitherPurpose } from "@/db/schema";\nexport const q = (db) => db.select().from(bookings).innerJoin(checkoutBookingsOfEitherPurpose, undefined);\n',
    ],
  ])("refuses %s", (_name, source) => {
    expect(refusals({ "src/features/x/y.ts": source }, "unfilteredTable")).not.toEqual([]);
  });

  it("leaves the views, the folders that hold both halves, and tests alone", () => {
    expect(
      refusals(
        {
          "src/features/x/y.ts":
            'import { crewMarks, fareCheckouts, seatMarks, tipCheckouts } from "@/db/schema";\nexport const t = [crewMarks, fareCheckouts, seatMarks, tipCheckouts];\n',
          "src/db/schema/payments.ts": namedRead("checkoutsOfEitherPurpose"),
          "src/db/boarding/new-gate.ts": namedRead("rollCallEventsBothSubjects"),
          "src/db/money/new-ledger.ts": namedRead("checkoutsOfEitherPurpose"),
          "src/db/trips/trips-record.ts": namedRead("rollCallEventsBothSubjects"),
          "src/features/x/y.test.ts": namedRead("checkoutsOfEitherPurpose"),
        },
        "unfilteredTable",
      ),
    ).toEqual([]);
  });
});
