import type { GearItemKind, GearServiceKind } from "@/lib/gear/gear";
import { DESK_PAYMENTS } from "@/lib/money/desk-payment";
import { BOAT_PAPERS } from "@/lib/safety/boat-safety";
import { boatSafetyNoticeText } from "./boat-safety-labels";
import { customerGearDueText, customerGearPieceText } from "./customer-gear-labels";
import { DESK_PAYMENT_KEYS } from "./desk-payment-labels";
import { gearItemKindLabel } from "./gear-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { diverTranslator } from "./messages";
import { ORDER_COLLECTION_KEYS, ORDER_PAID_AT_COUNTER_KEYS } from "./order-labels";
import { staffTranslator } from "./staff-messages";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

/**
 * The register's kinds. `GEAR_KIND_ORDER` is a display order typed
 * `readonly GearItemKind[]`, which the compiler cannot hold exhaustive — a
 * kind added to the union and forgotten there would drop out of this table
 * silently, so the codes are spelled here instead.
 */
const GEAR_ITEM_KINDS = everyCodeOf<GearItemKind>({
  bcd: true,
  regulator: true,
  wetsuit: true,
  boots: true,
  mask: true,
  fins: true,
  weights: true,
  dive_computer: true,
  gopro: true,
  tank: true,
  drysuit: true,
  hood: true,
  gloves: true,
  torch: true,
  dpv: true,
  smb: true,
  reel: true,
  camera: true,
  nitrox_analyzer: true,
  o2_kit: true,
  aed: true,
  first_aid_kit: true,
  flares: true,
  other: true,
});

const GEAR_SERVICE_KINDS = everyCodeOf<GearServiceKind>({
  service: true,
  hydro_test: true,
  visual_inspection: true,
  o2_clean: true,
  aed_pads: true,
  aed_battery: true,
  expiry: true,
  note: true,
});

export const GEAR_LABEL_MAP_CASES: readonly LabelMapCase[] = [
  {
    module: "boat-safety-labels.ts",
    map: "KIT_KEYS",
    rows: codeRows(GEAR_SERVICE_KINDS, (locale, clock) =>
      [false, true]
        .map((expired) =>
          boatSafetyNoticeText(staffTranslator(locale), locale, {
            code: "kit_clock",
            gearItemId: "unit",
            label: "AED",
            kind: "aed",
            clock,
            dueOn: "2026-10-21",
            expired,
            days: 2,
          }),
        )
        .join(" / "),
    ),
  },
  {
    module: "boat-safety-labels.ts",
    map: "PAPER_KEYS",
    rows: codeRows(BOAT_PAPERS, (locale, paper) =>
      [false, true]
        .map((expired) =>
          boatSafetyNoticeText(staffTranslator(locale), locale, {
            code: "paper",
            paper,
            dueOn: "2026-10-21",
            expired,
            days: 2,
          }),
        )
        .join(" / "),
    ),
  },

  {
    module: "customer-gear-labels.ts",
    map: "PIECE_KEYS",
    rows: codeRows(GEAR_ITEM_KINDS, (locale, kind) =>
      customerGearPieceText(diverTranslator(locale), { kind }),
    ),
  },
  {
    module: "customer-gear-labels.ts",
    map: "DUE_KEYS",
    rows: codeRows(GEAR_SERVICE_KINDS, (locale, clock) =>
      customerGearDueText(diverTranslator(locale), {
        clock,
        piece: "regulator",
        date: "2026-08-01",
      }),
    ),
  },
  {
    module: "desk-payment-labels.ts",
    map: "DESK_PAYMENT_KEYS",
    rows: codeRows(DESK_PAYMENTS, (locale, code) =>
      diverTranslator(locale)(DESK_PAYMENT_KEYS[code]),
    ),
  },
  {
    module: "gear-labels.ts",
    map: "KIND_SOURCES",
    // The one map in the directory whose value is a key *or* a redirection
    // into `rental-labels.ts`, so the resolver is the only honest door.
    rows: codeRows(GEAR_ITEM_KINDS, (locale, kind) =>
      gearItemKindLabel(staffTranslator(locale), kind),
    ),
  },
  {
    module: "order-labels.ts",
    map: "ORDER_COLLECTION_KEYS",
    rows: codeRows(keysOf(ORDER_COLLECTION_KEYS), (locale, collection) =>
      staffTranslator(locale)(ORDER_COLLECTION_KEYS[collection]),
    ),
  },
  {
    module: "order-labels.ts",
    map: "ORDER_PAID_AT_COUNTER_KEYS",
    rows: codeRows(keysOf(ORDER_PAID_AT_COUNTER_KEYS), (locale, collection) =>
      staffTranslator(locale)(ORDER_PAID_AT_COUNTER_KEYS[collection], { date: "Fri, Oct 9" }),
    ),
  },
];
