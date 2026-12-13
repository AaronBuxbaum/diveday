import type { WorkOrderLineKindValue } from "@/db/schema";
import {
  GEAR_ITEM_STATUSES,
  type GearItemKind,
  type GearReservationPhase,
  type GearServiceKind,
} from "@/lib/gear/gear";
import { type RentableItemKind, SUIT_CHOICES } from "@/lib/gear/rentals";
import { WORK_ORDER_OUTCOMES, WORK_ORDER_STATUSES } from "@/lib/gear/work-orders";
import { DESK_PAYMENTS } from "@/lib/money/desk-payment";
import { BOAT_PAPERS, MUST_CARRY_KIT_KINDS } from "@/lib/safety/boat-safety";
import type { RentalItemKind } from "@/lib/trips/dive-prep";
import { boatSafetyNoticeText } from "./boat-safety-labels";
import { customerGearDueText, customerGearPieceText } from "./customer-gear-labels";
import { DESK_PAYMENT_KEYS } from "./desk-payment-labels";
import {
  gearItemKindLabel,
  gearPhaseLabel,
  gearServiceKindLabel,
  gearStatusLabel,
} from "./gear-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { diverTranslator } from "./messages";
import {
  ORDER_COLLECTION_KEYS,
  ORDER_PAID_AT_COUNTER_KEYS,
  ORDER_STATUS_KEYS,
} from "./order-labels";
import { RENTAL_ITEM_KEYS } from "./packing-labels";
import { rentalItemLabel } from "./rental-labels";
import { staffTranslator } from "./staff-messages";
import { suitChoiceLabel } from "./suit-choice-labels";
import {
  workOrderLineKindLabel,
  workOrderOutcomeLabel,
  workOrderStatusLabel,
} from "./work-order-labels";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

const WORK_ORDER_LINE_KINDS = everyCodeOf<WorkOrderLineKindValue>({
  part: true,
  labor: true,
});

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

const GEAR_RESERVATION_PHASES = everyCodeOf<GearReservationPhase>({
  reserved: true,
  out: true,
  due_back_today: true,
  overdue: true,
  never_picked_up: true,
  returned: true,
});

const RENTAL_ITEM_KINDS = everyCodeOf<RentalItemKind>({
  bcd: true,
  regulator: true,
  wetsuit: true,
  boots: true,
  mask: true,
  fins: true,
  weights: true,
  dive_computer: true,
  gopro: true,
  drysuit: true,
  hood: true,
  gloves: true,
  torch: true,
  smb: true,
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
    module: "boat-safety-labels.ts",
    map: "MISSING_KEYS",
    rows: codeRows(MUST_CARRY_KIT_KINDS, (locale, kind) =>
      boatSafetyNoticeText(staffTranslator(locale), locale, { code: "kit_missing", kind }),
    ),
  },
  {
    module: "packing-labels.ts",
    map: "RENTAL_ITEM_KEYS",
    rows: codeRows(Object.keys(RENTAL_ITEM_KEYS) as RentableItemKind[], (locale, kind) =>
      diverTranslator(locale)(RENTAL_ITEM_KEYS[kind]),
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
    module: "gear-labels.ts",
    map: "STATUS_KEYS",
    rows: codeRows(GEAR_ITEM_STATUSES, (locale, status) =>
      gearStatusLabel(staffTranslator(locale), status),
    ),
  },
  {
    module: "gear-labels.ts",
    map: "SERVICE_KIND_KEYS",
    rows: codeRows(GEAR_SERVICE_KINDS, (locale, kind) =>
      gearServiceKindLabel(staffTranslator(locale), kind),
    ),
  },
  {
    module: "gear-labels.ts",
    map: "PHASE_KEYS",
    rows: codeRows(GEAR_RESERVATION_PHASES, (locale, phase) =>
      gearPhaseLabel(staffTranslator(locale), phase),
    ),
  },
  {
    module: "order-labels.ts",
    map: "ORDER_STATUS_KEYS",
    rows: codeRows(keysOf(ORDER_STATUS_KEYS), (locale, status) =>
      staffTranslator(locale)(ORDER_STATUS_KEYS[status]),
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
  {
    module: "rental-labels.ts",
    map: "RENTAL_ITEM_LABEL_KEYS",
    // Keyed by dive-prep's packing alphabet, which is the superset — the
    // register and the shop catalog both index this one map.
    rows: codeRows(RENTAL_ITEM_KINDS, (locale, kind) =>
      rentalItemLabel(staffTranslator(locale), kind),
    ),
  },
  {
    module: "suit-choice-labels.ts",
    map: "SUIT_CHOICE_KEYS",
    rows: codeRows(SUIT_CHOICES, (locale, choice) =>
      suitChoiceLabel(staffTranslator(locale), choice),
    ),
  },
  {
    module: "work-order-labels.ts",
    map: "STATUS_KEYS",
    rows: codeRows(WORK_ORDER_STATUSES, (locale, status) =>
      workOrderStatusLabel(staffTranslator(locale), status),
    ),
  },
  {
    module: "work-order-labels.ts",
    map: "LINE_KIND_KEYS",
    rows: codeRows(WORK_ORDER_LINE_KINDS, (locale, kind) =>
      workOrderLineKindLabel(staffTranslator(locale), kind),
    ),
  },
  {
    module: "work-order-labels.ts",
    map: "OUTCOME_KEYS",
    rows: codeRows(WORK_ORDER_OUTCOMES, (locale, outcome) =>
      workOrderOutcomeLabel(staffTranslator(locale), outcome),
    ),
  },
];
