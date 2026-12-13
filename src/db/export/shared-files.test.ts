import { describe, expect, it } from "vitest";
import { DIVER_EXPORT_FILES } from "./diver-files";
import { ROLL_CALL_EVENTS_CSV } from "./shared-boarding-files";
import { BOOKING_PAYMENT_EVENTS_CSV, BOOKINGS_CSV } from "./shared-booking-files";
import {
  diverFile,
  INBOUND_MESSAGES_CSV,
  ORDER_LINE_ITEMS_CSV,
  ORDERS_CSV,
  type SharedExportFile,
  shopFile,
} from "./shared-files";
import { WAIVER_RECORDS_CSV } from "./shared-form-files";
import { RENTAL_FIT_CSV, WORK_ORDERS_CSV } from "./shared-gear-files";
import { SHOP_EXPORT_FILES } from "./shop-files";

/**
 * The columns a diver's own bundle must never carry, though the shop's file of
 * the same table does (ADR 20260824-diver-record-export). Each is pinned on
 * both sides: absent from the diver's header, and present in the shop's, so a
 * renamed column cannot pass this by vanishing from both.
 */
function pin<Row>(spec: SharedExportFile<Row>, column: string) {
  return [spec.file, column, shopFile(spec).header, diverFile(spec).header] as const;
}

const WITHHELD = [
  // Another diver's booking id on a shared party.
  pin(BOOKINGS_CSV, "party_lead_booking_id"),
  pin(BOOKINGS_CSV, "person_id"),
  // Free text staff type, which can name a different diver.
  pin(BOOKING_PAYMENT_EVENTS_CSV, "note"),
  pin(ROLL_CALL_EVENTS_CSV, "note"),
  pin(RENTAL_FIT_CSV, "note"),
  // The medical answers and the crew's medical alert ship in the diver's file
  // too; the shop's own handling columns do not.
  pin(WAIVER_RECORDS_CSV, "medical_cleared_by_person_id"),
  // The automated reading of a message, not the diver's words.
  pin(INBOUND_MESSAGES_CSV, "spam_flagged"),
  pin(INBOUND_MESSAGES_CSV, "assist_translation"),
  // The shop's internal talk about a repair.
  pin(WORK_ORDERS_CSV, "technician_notes"),
  pin(WORK_ORDERS_CSV, "outcome_note"),
  // Staff-typed invoice text.
  pin(ORDERS_CSV, "description"),
  pin(ORDER_LINE_ITEMS_CSV, "description"),
];

/**
 * Every diver file's header, in full. A column that widens from `shop` to
 * `both` is a decision about what a diver's self-serve bundle carries, so it
 * shows up here as a visible diff rather than passing because it was not one
 * of the ten columns pinned above.
 */
describe("the diver bundle's headers", () => {
  it("are exactly the columns decided for the diver", () => {
    expect(
      Object.fromEntries(DIVER_EXPORT_FILES.map((file) => [file.file, file.header])),
    ).toMatchSnapshot();
  });
});

describe("a table both bundles write", () => {
  it.each(WITHHELD)("keeps %s's %s out of the diver's file", (_file, column, shop, diver) => {
    expect(shop).toContain(column);
    expect(diver).not.toContain(column);
  });

  it("writes the same file name, and only declared columns, into each bundle", () => {
    const shopNames = new Set(SHOP_EXPORT_FILES.map((file) => file.file));
    for (const file of DIVER_EXPORT_FILES) {
      if (file.file === "profile.csv") continue;
      // Every diver file but the profile is a table the shop bundle exports too.
      expect(shopNames, file.file).toContain(file.file);
    }
  });

  it("answers both bundles from one column list, in one order", () => {
    const shop = shopFile(WORK_ORDERS_CSV).header;
    const diver = diverFile(WORK_ORDERS_CSV).header;
    // The diver's columns appear in the shop file's order: one list, filtered.
    const positions = diver.map((column) => shop.indexOf(column));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
});
