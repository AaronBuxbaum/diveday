/**
 * The one definition of what a shop can rent, read by both fit forms, settings and the actions. "boots"
 * rides with a wetsuit (src/lib/trips/dive-prep.ts). Nitrox is a per-booking fill gated by a verified card
 * but stored in the same catalog ({@link NITROX_CATALOG_ITEM}, {@link shopOffersNitrox}).
 */

import { type ParticipantType, rentsGear, rentsKind } from "@/lib/bookings/participant-types";
import type { GearItemKind } from "@/lib/gear/gear";

export type RentableItemKind =
  | "bcd"
  | "regulator"
  | "wetsuit"
  | "mask"
  | "fins"
  | "weights"
  | "dive_computer"
  | "gopro"
  | "drysuit"
  | "hood"
  | "gloves"
  | "torch"
  | "smb";

/** The gear a diver's last trip carried, to seed their next booking (`lastGearFor`). */
export type LastGear = { nitrox: boolean; rentedKinds: RentableItemKind[] };

/** Every checkout pick has an explicit flag, including independent mask and fins. */
export function rentalFlagsFromKinds(
  kinds: readonly RentableItemKind[],
): Record<RentalFitField, boolean> {
  const rented = new Set(kinds);
  return {
    rentsBcd: rented.has("bcd"),
    rentsRegulator: rented.has("regulator"),
    rentsWetsuit: rented.has("wetsuit"),
    rentsMask: rented.has("mask"),
    rentsFins: rented.has("fins"),
    rentsWeights: rented.has("weights"),
    rentsDiveComputer: rented.has("dive_computer"),
    rentsGopro: rented.has("gopro"),
    rentsDrysuit: rented.has("drysuit"),
    rentsHood: rented.has("hood"),
    rentsGloves: rented.has("gloves"),
    rentsTorch: rented.has("torch"),
    rentsSmb: rented.has("smb"),
  };
}

/** Everything a shop's catalog can hold: the rental-fit gear plus nitrox fills. */
export type ShopCatalogKind = RentableItemKind | "nitrox";

export type RentalFitField =
  | "rentsBcd"
  | "rentsRegulator"
  | "rentsWetsuit"
  | "rentsMask"
  | "rentsFins"
  | "rentsWeights"
  | "rentsDiveComputer"
  | "rentsGopro"
  | "rentsDrysuit"
  | "rentsHood"
  | "rentsGloves"
  | "rentsTorch"
  | "rentsSmb";

export type RentableItem = {
  kind: RentableItemKind;
  /** The `rental_fit_profiles` boolean column this item toggles. */
  field: RentalFitField;
  /** The HTML checkbox `name` the capture forms and actions agree on. */
  name: string;
  /**
   * Whether a diver with no fit is assumed to want this (GoPro off): a packing assumption seeding fit
   * forms and new catalogs. The booking picker ignores it, since there a tick is a paid line
   * (ADR 20260801-checkout-upsells-rental-gear).
   */
  defaultRented: boolean;
};

/** `kind` is the only code callers need: staff words via `rentableItemLabel`, the diver form via diver.json. */
export const RENTABLE_ITEMS: readonly RentableItem[] = [
  { kind: "bcd", field: "rentsBcd", name: "bcd", defaultRented: true },
  {
    kind: "regulator",
    field: "rentsRegulator",
    name: "regulator",
    defaultRented: true,
  },
  {
    kind: "wetsuit",
    field: "rentsWetsuit",
    name: "wetsuit",
    defaultRented: true,
  },
  { kind: "mask", field: "rentsMask", name: "mask", defaultRented: true },
  {
    kind: "fins",
    field: "rentsFins",
    name: "fins",
    defaultRented: true,
  },
  {
    kind: "weights",
    field: "rentsWeights",
    name: "weights",
    defaultRented: true,
  },
  {
    kind: "dive_computer",
    field: "rentsDiveComputer",
    name: "diveComputer",
    defaultRented: true,
  },
  { kind: "gopro", field: "rentsGopro", name: "gopro", defaultRented: false },
  // Kit a particular dive calls for, all default off. The drysuit's size is a drysuit scale (girth
  // letter, trailing `T` for tall). Lights and SMBs are one size. Hood and gloves are separate sized
  // kinds (H-20261007-hood-glove-sizes), free text reaching the packing list verbatim.
  { kind: "drysuit", field: "rentsDrysuit", name: "drysuit", defaultRented: false },
  { kind: "hood", field: "rentsHood", name: "hood", defaultRented: false },
  { kind: "gloves", field: "rentsGloves", name: "gloves", defaultRented: false },
  { kind: "torch", field: "rentsTorch", name: "torch", defaultRented: false },
  { kind: "smb", field: "rentsSmb", name: "smb", defaultRented: false },
] as const;

/** The nitrox fill's catalog entry: no fit column, default off. */
const NITROX_CATALOG_ITEM = {
  kind: "nitrox",
  name: "nitrox",
  defaultRented: false,
} as const satisfies { kind: ShopCatalogKind; name: string; defaultRented: boolean };

/** Every entry a shop's "what we rent" settings can show and save. */
export const SHOP_CATALOG_ITEMS = [...RENTABLE_ITEMS, NITROX_CATALOG_ITEM] as const;

/** The catalog a new shop starts with: the core gear, not the optional add-ons. */
export const DEFAULT_SHOP_RENTAL_ITEMS: RentableItemKind[] = RENTABLE_ITEMS.filter(
  (item) => item.defaultRented,
).map((item) => item.kind);

const KINDS = new Set<string>(SHOP_CATALOG_ITEMS.map((item) => item.kind));

/** Narrow arbitrary stored/form strings to the known catalog kinds, order preserved. */
export function toRentableKinds(values: readonly string[]): ShopCatalogKind[] {
  const seen = new Set<string>();
  const kinds: ShopCatalogKind[] = [];
  for (const value of values) {
    if (KINDS.has(value) && !seen.has(value)) {
      seen.add(value);
      kinds.push(value as ShopCatalogKind);
    }
  }
  return kinds;
}

/** The rentable gear a shop offers, in canonical order, from its stored catalog. */
export function offeredRentableItems(
  rentalItems: readonly string[],
  /**
   * Kinds the course fee includes (`courses.included_rental_kinds`); empty offers the whole catalog.
   * Otherwise everything is asked, included kinds unpriced, except personal mask and fins.
   */
  courseIncluded: readonly RentableItemKind[] = [],
): RentableItem[] {
  const offered = new Set(toRentableKinds(rentalItems));
  const included = new Set(courseIncluded);
  return RENTABLE_ITEMS.filter(
    (item) =>
      offered.has(item.kind) &&
      (included.size === 0 || included.has(item.kind) || !PERSONAL_RENTAL_KINDS.has(item.kind)),
  );
}

/** The rental kinds that are a student's personal gear on a course unless its fee includes them. */
const PERSONAL_RENTAL_KINDS: ReadonlySet<RentableItemKind> = new Set(["mask", "fins"]);

/** A course's included rental kinds, as every reader takes them. */
export type CourseIncludedGear = { includedRentalKinds: readonly RentableItemKind[] };

/**
 * What the booking form may charge for gear: the catalog on a departure, nothing on a course whose fee
 * includes gear (sizes asked on `/ready`). `bookSpot` parses from this so a forged post buys nothing
 * unoffered. Nitrox is gated apart (`nitroxAvailableOn`).
 */
export function checkoutRentableItems(
  rentalItems: readonly string[],
  course: CourseIncludedGear | null | undefined,
): RentableItem[] {
  return (course?.includedRentalKinds.length ?? 0) > 0 ? [] : offeredRentableItems(rentalItems);
}

/** Posted or stored values narrowed to rental kinds, catalog order, deduplicated; nitrox and unknowns dropped. */
export function toIncludedRentalKinds(values: readonly unknown[]): RentableItemKind[] {
  const given = new Set(values);
  return RENTABLE_ITEMS.filter((item) => given.has(item.kind)).map((item) => item.kind);
}

/** The rented kinds a student pays the shop for: everything the course fee leaves out. */
export function chargedRentalKinds(
  rented: readonly RentableItemKind[],
  courseIncluded: readonly RentableItemKind[],
): RentableItemKind[] {
  const included = new Set(courseIncluded);
  return rented.filter((kind) => !included.has(kind));
}

/**
 * The fit columns the catalog asked about, so a writer can tell an unticked box (which posts nothing)
 * from a question never asked ({@link offeredRentableItems}). See {@link NOTHING_RENTED}.
 */
export function offeredRentalFitFields(rentalItems: readonly string[]): Set<RentalFitField> {
  return new Set(offeredRentableItems(rentalItems).map((item) => item.field));
}

/** Every `rents_*` flag off. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "NOTHING_RENTED". */
export const NOTHING_RENTED = Object.fromEntries(
  RENTABLE_ITEMS.map((item) => [item.field, false]),
) as Record<RentalFitField, boolean>;

/**
 * What the diver wears and whether it is ours, one choice over the three suit columns
 * (H-20260916-rental-fit-describe-shop): `own_wetsuit` (weighting packs to a number), `rents_wetsuit`
 * (with boots), `own_drysuit` (weighting settled in the water), `rents_drysuit`.
 */
export const SUIT_CHOICES = [
  "own_wetsuit",
  "rents_wetsuit",
  "own_drysuit",
  "rents_drysuit",
] as const;
export type SuitChoice = (typeof SUIT_CHOICES)[number];

/** The catalog kinds the suit choice answers for, and so no longer ticks of their own. */
export const SUIT_KINDS: ReadonlySet<RentableItemKind> = new Set(["wetsuit", "drysuit"]);

/**
 * The scuba unit: BCD, regulator, tank, weights (the tank is never a rental line). What "gear included"
 * means by default; mask, fins, snorkel and boots are personal, the suit and nitrox priced unless included.
 */
export const SCUBA_UNIT_PRESET: readonly RentableItemKind[] = ["bcd", "regulator", "weights"];
export const SCUBA_UNIT_KINDS: ReadonlySet<RentableItemKind> = new Set(SCUBA_UNIT_PRESET);

/** At most one suit: the drysuit when both arrive, as `recordRentalFit` does, so checkout matches packing. */
export function withOneSuit<K extends string>(kinds: readonly K[]): K[] {
  return kinds.includes("drysuit" as K) ? kinds.filter((kind) => kind !== "wetsuit") : [...kinds];
}

/** The three suit columns, as one choice states them. */
export type SuitFlags = { rentsWetsuit: boolean; rentsDrysuit: boolean; divesDry: boolean };

/** The stored columns a choice writes. */
export function suitFlags(choice: SuitChoice): SuitFlags {
  return {
    rentsWetsuit: choice === "rents_wetsuit",
    rentsDrysuit: choice === "rents_drysuit",
    divesDry: choice === "own_drysuit" || choice === "rents_drysuit",
  };
}

/** The choice a stored fit reads as: rented before own, drysuit before wetsuit (the safer default). */
function suitChoiceOf(fit: Partial<SuitFlags> | null | undefined): SuitChoice {
  if (fit?.rentsDrysuit) return "rents_drysuit";
  if (fit?.divesDry) return "own_drysuit";
  if (fit?.rentsWetsuit) return "rents_wetsuit";
  return "own_wetsuit";
}

/** The choice a form opens on: stored, else the shop's rental wetsuit, else own. */
export function defaultSuitChoice(
  fit: Partial<SuitFlags> | null | undefined,
  rentalItems: readonly string[],
): SuitChoice {
  if (fit) return suitChoiceOf(fit);
  return toRentableKinds(rentalItems).includes("wetsuit") ? "rents_wetsuit" : "own_wetsuit";
}

/** Narrows an untrusted form value; anything else is no answer at all. */
function parseSuitChoice(value: unknown): SuitChoice | undefined {
  return SUIT_CHOICES.find((choice) => choice === value);
}

/** The suit columns a posted `suit` states, or nothing for an invalid post (never three `false`s). */
export function suitFlagsFromPost(value: unknown): Partial<SuitFlags> {
  const choice = parseSuitChoice(value);
  return choice ? suitFlags(choice) : {};
}

/**
 * The suit choices offered: both "own" answers, rentals the catalog offers, and the diver's stored
 * choice regardless, so a catalog edit never rewrites their answer on next save.
 */
export function offeredSuitChoices(
  rentalItems: readonly string[],
  stored: SuitChoice,
): SuitChoice[] {
  const offered = new Set(toRentableKinds(rentalItems));
  return SUIT_CHOICES.filter(
    (choice) =>
      choice === stored ||
      choice === "own_wetsuit" ||
      choice === "own_drysuit" ||
      (choice === "rents_wetsuit" && offered.has("wetsuit")) ||
      (choice === "rents_drysuit" && offered.has("drysuit")),
  );
}

/** Whether this shop fills nitrox tanks at all — the first of the two gates below. */
export function shopOffersNitrox(rentalItems: readonly string[]): boolean {
  return toRentableKinds(rentalItems).includes("nitrox");
}

/** Nitrox may be asked for here: the shop fills and the course permits. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "nitroxAvailableOn". */
export function nitroxAvailableOn(
  rentalItems: readonly string[],
  course: { nitroxCompatible: boolean } | null | undefined,
): boolean {
  return shopOffersNitrox(rentalItems) && (course?.nitroxCompatible ?? true);
}

/** Ask for a nitrox card not yet asked. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "nitroxCardWanted". */
export function nitroxCardWanted(
  rentalItems: readonly string[],
  course: { nitroxCompatible: boolean } | null | undefined,
  card: { verified: boolean; onFile: boolean },
): boolean {
  return nitroxAvailableOn(rentalItems, course) && !card.verified && !card.onFile;
}

/** Fit pieces with a size to record, in order. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "SIZED_RENTAL_KINDS". */
export const SIZED_RENTAL_KINDS = [
  "bcd",
  "wetsuit",
  "boots",
  "fins",
  "weights",
  "drysuit",
  "hood",
  "gloves",
] as const;

export type SizedRentalKind = (typeof SIZED_RENTAL_KINDS)[number];

/** Text limits for every `rental_fit_profiles` writer. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "RENTAL_FIT_TEXT_LIMITS". */
export const RENTAL_FIT_TEXT_LIMITS = { size: 40, weightPreference: 120 } as const;

/** The size column per sized kind, one map for the fit editor and the evening's "keep it". */
export const SIZED_RENTAL_FIT_COLUMN = {
  bcd: "bcdSize",
  wetsuit: "wetsuitSize",
  boots: "bootSize",
  fins: "finSize",
  weights: "weightPreference",
  drysuit: "drysuitSize",
  hood: "hoodSize",
  gloves: "gloveSize",
} as const satisfies Record<SizedRentalKind, string>;

const SIZED_KIND_OF_GEAR_KIND: Record<GearItemKind, SizedRentalKind | null> = {
  bcd: "bcd",
  regulator: null,
  wetsuit: "wetsuit",
  boots: "boots",
  mask: null,
  fins: "fins",
  weights: "weights",
  dive_computer: null,
  gopro: null,
  tank: null,
  drysuit: "drysuit",
  hood: "hood",
  gloves: "gloves",
  torch: null,
  dpv: null,
  smb: null,
  reel: null,
  camera: null,
  nitrox_analyzer: null,
  o2_kit: null,
  aed: null,
  first_aid_kit: null,
  flares: null,
  other: null,
};

/** The sized fit kind a gear unit answers for, or null. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "sizedRentalKindOfGearKind". */
export function sizedRentalKindOfGearKind(gearKind: GearItemKind): SizedRentalKind | null {
  return SIZED_KIND_OF_GEAR_KIND[gearKind];
}

/** The rents-and-sizes half of a stored fit, declared structurally since `src/lib` cannot import `src/db`. */
export type RentalFitSizes = {
  rentsBcd: boolean;
  rentsWetsuit: boolean;
  rentsMask: boolean;
  rentsFins: boolean;
  rentsWeights: boolean;
  rentsDrysuit: boolean;
  rentsHood: boolean;
  rentsGloves: boolean;
  bcdSize: string | null;
  wetsuitSize: string | null;
  drysuitSize: string | null;
  hoodSize: string | null;
  gloveSize: string | null;
  bootSize: string | null;
  finSize: string | null;
  weightPreference: string | null;
  /** When a fit was stated; null is a note-only row, `undefined` reads as stated (`fit_stated_at`). */
  fitStatedAt?: Date | null;
};

/** Whether a fit is usable, as a code: `not_recorded` (never asked) differs from `incomplete` (half blank). */
export type RentalFitCompleteness =
  | { state: "not_recorded" }
  | { state: "complete" }
  | { state: "incomplete"; missing: SizedRentalKind[] };

/** Blank, whitespace, and absent are the same thing: no size on file. */
function recorded(value: string | null | undefined): boolean {
  return Boolean(value?.trim());
}

/** Complete when every rented item has its size. Why: `docs/engineering/code-notes/lib-gear-rentals.md`, "rentalFitCompleteness". */
export function rentalFitCompleteness(
  fit: RentalFitSizes | null | undefined,
  offeredKinds?: readonly string[],
  participantType?: ParticipantType,
): RentalFitCompleteness {
  // Nothing to rent is nothing to size: a rider stays aboard, so neither "no
  // fit on file" nor a dive size they once gave is a gap on this seat.
  if (participantType !== undefined && !rentsGear(participantType)) return { state: "complete" };
  // A note-only row is no fit, not an incomplete one; `fitStatedAt` is the difference.
  if (!fit || fit.fitStatedAt === null) return { state: "not_recorded" };
  const offered = offeredKinds ? new Set<string>(toRentableKinds(offeredKinds)) : null;
  const offers = (kind: RentableItemKind) =>
    (offered === null || offered.has(kind)) &&
    (participantType === undefined || rentsKind(participantType, kind));
  const required: { kind: SizedRentalKind; rented: boolean; value: string | null }[] = [
    { kind: "bcd", rented: fit.rentsBcd && offers("bcd"), value: fit.bcdSize },
    { kind: "wetsuit", rented: fit.rentsWetsuit && offers("wetsuit"), value: fit.wetsuitSize },
    { kind: "boots", rented: fit.rentsWetsuit && offers("wetsuit"), value: fit.bootSize },
    { kind: "fins", rented: fit.rentsFins && offers("fins"), value: fit.finSize },
    { kind: "weights", rented: fit.rentsWeights && offers("weights"), value: fit.weightPreference },
    // No `boots` row beside it, unlike the wetsuit: a drysuit's boots are part
    // of the suit, so this one size is the whole answer.
    { kind: "drysuit", rented: fit.rentsDrysuit && offers("drysuit"), value: fit.drysuitSize },
    { kind: "hood", rented: fit.rentsHood && offers("hood"), value: fit.hoodSize },
    { kind: "gloves", rented: fit.rentsGloves && offers("gloves"), value: fit.gloveSize },
  ];
  const missing = required
    .filter((item) => item.rented && !recorded(item.value))
    .map((item) => item.kind);
  return missing.length === 0 ? { state: "complete" } : { state: "incomplete", missing };
}

/** The size on file for one sized item, trimmed, or null: the recall sentence names only what the shop holds (ADR 20260904-reef-all-the-way-down). */
export function sizeForRentalItem(
  fit: RentalFitSizes | null | undefined,
  kind: SizedRentalKind,
): string | null {
  if (!fit) return null;
  const value = {
    bcd: fit.bcdSize,
    wetsuit: fit.wetsuitSize,
    boots: fit.bootSize,
    fins: fit.finSize,
    weights: fit.weightPreference,
    drysuit: fit.drysuitSize,
    hood: fit.hoodSize,
    gloves: fit.gloveSize,
  }[kind];
  return value?.trim() || null;
}

/**
 * The core "set", dive computer included (H-20260724-initial-gear-policy-sizing). A partial set is quoted
 * at the cheaper of set price or pieces ({@link quoteRentalFit}); GoPro and nitrox are always separate.
 */
export const CORE_RENTAL_KINDS = [
  "mask",
  "bcd",
  "regulator",
  "wetsuit",
  "fins",
  "weights",
  "dive_computer",
] as const satisfies readonly RentableItemKind[];

/** A shop's rental prices in minor units: a quote only, never inventory. Unpriced items aren't quoted. */
export type RentalPricing = {
  /** Price for the full core set (all of {@link CORE_RENTAL_KINDS}). null = no set price. */
  setCents: number | null;
  /** Per-piece price for each rentable item. A missing key means "not priced online". */
  perItemCents: Partial<Record<RentableItemKind, number>>;
  /** Nitrox surcharge, charged per dive. null = not priced online. */
  nitroxCents: number | null;
};

export const EMPTY_RENTAL_PRICING: RentalPricing = {
  setCents: null,
  perItemCents: {},
  nitroxCents: null,
};

/** True when a shop has set at least one rental price — drives whether divers see any pricing. */
export function hasAnyRentalPricing(pricing: RentalPricing): boolean {
  return (
    pricing.setCents !== null ||
    pricing.nitroxCents !== null ||
    Object.keys(pricing.perItemCents).length > 0
  );
}

type RentalQuoteLine = {
  /** `"set"` and `"nitrox"` are synthetic; every other value is a rentable kind. */
  kind: RentableItemKind | "set" | "nitrox";
  cents: number;
};

type RentalQuote = {
  lines: RentalQuoteLine[];
  subtotalCents: number;
  /** The piece-by-piece cost a surface strikes through when the set won; equals `subtotalCents` otherwise. */
  listSubtotalCents: number;
  /** `listSubtotalCents - subtotalCents`; `0` when the set price didn't win. */
  setSavingsCents: number;
  /** Chosen kinds the shop has not priced online, so a quote is never silently short. */
  unpricedKinds: RentableItemKind[];
};

/**
 * What a diver is quoted: core items at the cheaper of set or pieces (only when every rented core piece
 * is priced), GoPro and nitrox separate, unpriced kinds in `unpricedKinds`. `plannedDives` scales nitrox.
 */
export function quoteRentalFit(
  pricing: RentalPricing,
  fit: {
    rentedKinds: readonly RentableItemKind[];
    /** The kinds this shop stocks; the set is every core item it offers. */
    offeredKinds: readonly RentableItemKind[];
    wantsNitrox: boolean;
    plannedDives: number;
  },
): RentalQuote {
  const rented = new Set(fit.rentedKinds);
  const offered = new Set(fit.offeredKinds);
  const lines: RentalQuoteLine[] = [];
  const unpricedKinds: RentableItemKind[] = [];

  // The piece-by-piece total, diverging only on the set branch.
  let listSubtotalCents = 0;

  const offeredCore = CORE_RENTAL_KINDS.filter((kind) => offered.has(kind));
  const rentedCore = offeredCore.filter((kind) => rented.has(kind));
  if (rentedCore.length > 0) {
    const perPieceLines: RentalQuoteLine[] = [];
    let perPieceTotal = 0;
    let everyRentedCorePiecePriced = true;
    for (const kind of rentedCore) {
      const cents = pricing.perItemCents[kind];
      if (cents === undefined) {
        everyRentedCorePiecePriced = false;
        unpricedKinds.push(kind);
      } else {
        perPieceLines.push({ kind, cents });
        perPieceTotal += cents;
      }
    }
    if (
      everyRentedCorePiecePriced &&
      pricing.setCents !== null &&
      pricing.setCents <= perPieceTotal
    ) {
      lines.push({ kind: "set", cents: pricing.setCents });
    } else {
      lines.push(...perPieceLines);
    }
    listSubtotalCents += perPieceTotal;
  }

  // Everything outside the set: the GoPro and the kit a particular dive calls
  // for (drysuit, hood, gloves, torch, SMB), each its own line at its own price.
  const coreKinds: readonly RentableItemKind[] = CORE_RENTAL_KINDS;
  for (const { kind } of RENTABLE_ITEMS) {
    if (coreKinds.includes(kind) || !rented.has(kind)) continue;
    const cents = pricing.perItemCents[kind];
    if (cents === undefined) unpricedKinds.push(kind);
    else {
      lines.push({ kind, cents });
      listSubtotalCents += cents;
    }
  }

  if (fit.wantsNitrox && pricing.nitroxCents !== null) {
    const dives = Math.max(1, fit.plannedDives);
    lines.push({
      kind: "nitrox",
      cents: pricing.nitroxCents * dives,
    });
    listSubtotalCents += pricing.nitroxCents * dives;
  }

  const subtotalCents = lines.reduce((sum, line) => sum + line.cents, 0);
  return {
    lines,
    subtotalCents,
    listSubtotalCents,
    setSavingsCents: Math.max(0, listSubtotalCents - subtotalCents),
    unpricedKinds,
  };
}
