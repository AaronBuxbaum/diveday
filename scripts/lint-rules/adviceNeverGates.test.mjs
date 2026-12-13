import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const GATES = [
  "src/lib/boarding/readiness/calculate.ts",
  "src/lib/boarding/readiness-summary.ts",
  "src/lib/boarding/roll-call-readiness.ts",
  "src/lib/bookings/trip-admission.ts",
  "src/lib/bookings/trip-admission-gate.ts",
  "src/lib/waivers/medical.ts",
  "src/lib/public-site/referrals.ts",
  "src/db/boarding/readiness/load.ts",
  "src/db/waivers/waivers-medical.ts",
  "src/db/waivers/waivers-medical-holds.ts",
  "src/db/waivers/waivers-medical-types.ts",
];

describe("adviceNeverGates", () => {
  it.each([
    ["the alert's import", 'import { medicalAlertText } from "@/lib/safety/medical-alert";\n'],
    ["a read of the alert", "export const gate = (row) => row.medicalAlert !== null;\n"],
    ["a drafted alert", "export const gate = (row) => Boolean(row.draftMedicalAlert);\n"],
    ["the column's SQL name", 'export const column = "medical_alert";\n'],
    ["the reminder's flag", "export const gate = (trip) => trip.exceedsNoDecoLimits;\n"],
    [
      "the reminder's predicate",
      'import { needsDecompressionCardReminder } from "@/lib/safety/decompression-reminder";\n',
    ],
  ])("refuses %s in every gate", (_name, source) => {
    const seen = refusals(
      Object.fromEntries(GATES.map((file) => [file, source])),
      "adviceNeverGates",
    );
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual([...GATES].sort());
  });

  it("leaves the manifest, the page and the gates' tests alone", () => {
    const source = "export const show = (row) => row.medicalAlert ?? row.exceedsNoDecoLimits;\n";
    expect(
      refusals(
        {
          "src/lib/boarding/manifests.ts": source,
          "src/features/boarding/manifest-deck/rows.ts": source,
          "src/lib/boarding/readiness/calculate.test.ts": source,
        },
        "adviceNeverGates",
      ),
    ).toEqual([]);
  });

  it("leaves a gate that reads neither alone", () => {
    expect(
      refusals(
        {
          "src/lib/boarding/readiness/calculate.ts":
            "export const gate = (row) => row.waiverSigned;\n",
        },
        "adviceNeverGates",
      ),
    ).toEqual([]);
  });
});
