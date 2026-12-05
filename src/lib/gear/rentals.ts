/**
 * The one definition of what a shop can rent. Both rental-fit forms (diver and
 * staff), the shop settings catalog, and the persistence actions read this list
 * so the checkbox set, the stored columns, and the shop's offer never drift
 * apart. "boots" is deliberately absent: it is not selected on its own but rides
 * along with a wetsuit in the prep list (src/lib/trips/dive-prep.ts).
 *
 * Nitrox fills are a separate concept, kept out of this list: most shops don't
 * fill Nitrox at all, and unlike the items above a fill has no size or
 * `rental_fit_profiles` column — it's a per-booking request, gated by a
 * verified card (src/db/gear/nitrox.ts). It still lives in the same stored catalog
 * (`shops.rental_items`) so shop settings has one "what we offer" list; see
 * {@link NITROX_CATALOG_ITEM} and {@link shopOffersNitrox}.
 */

import { type ParticipantType, rentsGear, rentsKind } from "@/lib/bookings/participant-types";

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

/**
 * The gear a diver's last trip with the shop carried, to start their next
 * booking's gear step from. Read by
 * `lastGearFor` (`src/features/bookings/booking-handoff/store.ts`).
 */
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
   * Whether a diver with no fit on file is *assumed* to want this. Core gear a
   * shop stocks for everyone defaults on, as does the dive computer (safety kit
   * most divers want); only the GoPro defaults off, so nobody is packed a GoPro
   * they never asked for.
   *
   * This is a packing assumption, never a purchase. It seeds the post-booking
   * rental-fit form, the staff fit editor, and a new shop's catalog
   * ({@link DEFAULT_SHOP_RENTAL_ITEMS}) — all places where a tick only states a
   * plan. The booking form's gear picker deliberately ignores it and starts
   * empty, because there the same tick is a paid line item on the diver's card
   * (docs ADR 20260801-checkout-upsells-rental-gear).
   */
  defaultRented: boolean;
};

/**
 * `kind` is the only code a caller needs — this file returns codes, never
 * rendered words. A staff surface resolves a word through
 * `src/i18n/rental-labels.ts`'s `rentableItemLabel` (staff bundle); the diver
 * rental-fit form (`RentalFitForm.tsx`, the only diver-facing caller of this
 * list) resolves its own words against diver.json, since a shared label here
 * would tie one bundle to the other (see the domain-strings-common notes on a
 * function rendered on both a staff and a diver page).
 */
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
  // **The kit a particular dive calls for**, rather than the kit everybody
  // takes (reported 2026-09-06: a shop's rental list could not say it
  // rents drysuits). Every one defaults off, so a shop that leaves them alone
  // is where it was and no diver is ever packed one they did not ask for.
  //
  // The drysuit is the one add-on that carries a size, on a drysuit
  // scale rather than the wetsuit's: a letter for girth and a trailing `T`
  // for the tall cut, which is how a rental wall is stocked.
  //
  // A dive light and an SMB carry none and want none — both are one size off
  // the shelf.
  //
  // **A hood and gloves are two kinds, each with a size** (H-20261007-hood-glove-sizes, issue
  // #1816; `dive-domain-expert`, issue #1805). Hoods and gloves both rack by
  // size and thickness (S–XL, 3/5/7 mm); a hood two sizes big flushes on every descent, and
  // gloves a size small cannot be pulled onto a wet hand at the dock. A
  // warm-water diver takes gloves and no hood, a quarry diver takes both in
  // different thicknesses, so one checkbox could say neither. Each size is
  // free text, like the drysuit's, and reaches the packing list verbatim.
  { kind: "drysuit", field: "rentsDrysuit", name: "drysuit", defaultRented: false },
  { kind: "hood", field: "rentsHood", name: "hood", defaultRented: false },
  { kind: "gloves", field: "rentsGloves", name: "gloves", defaultRented: false },
  { kind: "torch", field: "rentsTorch", name: "torch", defaultRented: false },
  { kind: "smb", field: "rentsSmb", name: "smb", defaultRented: false },
] as const;

/**
 * The catalog entry for nitrox fills — shaped like {@link RentableItem} minus
 * `field`, since a fill has no `rental_fit_profiles` column to toggle. Most
 * shops don't fill Nitrox, so this defaults off, unlike every core gear
 * item above.
 */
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
   * The rental kinds the departure's course includes in its fee
   * (`courses.included_rental_kinds`). Empty, or left out, offers
   * the whole catalog. Otherwise a student is asked about everything the shop
   * rents, the kinds the fee includes with no price and the rest at the shop's
   * price (a cold-water student still needs a hood and gloves sized), except
   * the mask and fins the fee leaves out: those are personal gear, and
   * `packingConfidence` lists them under "Bring".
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
 * **What the booking form may put on the card for gear**:
 * the shop's rental catalog on an ordinary departure, and nothing on a session
 * of a course whose fee includes any gear. There the included kinds are the
 * fee's, and their sizes and the rest (the suit, the scuba unit when the fee
 * leaves it out) are asked after booking, on `/ready` (`RentalFitForm`), where
 * a price is an estimate settled at the shop. `BookingGearFields` renders from
 * this list and `bookSpot` parses and charges from it, so a hand-built post
 * cannot buy what the form never offered. Nitrox is a fill, not a rental, and
 * is gated apart (`nitroxAvailableOn`).
 */
export function checkoutRentableItems(
  rentalItems: readonly string[],
  course: CourseIncludedGear | null | undefined,
): RentableItem[] {
  return (course?.includedRentalKinds.length ?? 0) > 0 ? [] : offeredRentableItems(rentalItems);
}

/**
 * Posted or stored values narrowed to rental kinds, in catalog order, each
 * once. Nitrox is a fill, never part of a course fee, so it is dropped with
 * anything else unknown.
 */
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
 * Which `rental_fit_profiles` boolean columns a shop's current catalog has
 * anything to say about — the offered items' fields, so a writer can tell a box
 * the diver unticked from a question no form ever put to them.
 *
 * An unchecked HTML checkbox posts nothing at all, so the post alone cannot
 * separate the two, and a writer that checked `"drysuit" in formData` would
 * read every genuinely unticked box as "never asked" and make a flag
 * impossible to turn off. The shop's catalog is what can separate them, because
 * it is what decided which checkboxes rendered in the first place
 * ({@link offeredRentableItems}, read by all four fit surfaces).
 *
 * "This diver rents nothing" is the same list with every answer `false`
 * ({@link NOTHING_RENTED}).
 */
export function offeredRentalFitFields(rentalItems: readonly string[]): Set<RentalFitField> {
  return new Set(offeredRentableItems(rentalItems).map((item) => item.field));
}

/**
 * "This diver rents nothing" — every `rents_*` flag off, from the one list that
 * defines them.
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "NOTHING_RENTED".
 */
export const NOTHING_RENTED = Object.fromEntries(
  RENTABLE_ITEMS.map((item) => [item.field, false]),
) as Record<RentalFitField, boolean>;

/**
 * **What the diver wears, and whether it is ours** — one answer for the three
 * suit columns (H-20260916-rental-fit-describe-shop).
 *
 * A diver dives one suit. The fit used to ask two independent questions, rent
 * a wetsuit? rent a drysuit?, and could hold both; the drysuit then won
 * silently, and a diver in their own drysuit could not say so at all. Every
 * full fit form now asks this as one choice, so the four combinations that are
 * real are the only ones a form can post:
 *
 * - `own_wetsuit` — their own wetsuit, or none: nothing to pack, and their
 *   stated weighting is a number to pack to.
 * - `rents_wetsuit` — one of ours, with boots beside it.
 * - `own_drysuit` — their own drysuit: nothing to pack, and the weighting is
 *   settled in the water.
 * - `rents_drysuit` — one of ours, boots on.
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
 * **The scuba unit**: BCD, regulator, tank and weights (the tank is never a
 * rental line). It is what a course fee includes when a shop ticks "gear
 * included" and leaves the preset alone, and what a student on
 * any course is asked about whoever pays for it. Not personal gear: mask,
 * fins, snorkel and boots are the student's to bring unless the fee includes
 * them, which most shops require of a student anyway, and not the suit or a
 * nitrox fill, which keep the shop's price unless the fee includes the suit
 * (dive-domain review of layer r5-3, FIX 7).
 */
export const SCUBA_UNIT_PRESET: readonly RentableItemKind[] = ["bcd", "regulator", "weights"];
export const SCUBA_UNIT_KINDS: ReadonlySet<RentableItemKind> = new Set(SCUBA_UNIT_PRESET);

/**
 * A rental pick holding at most one suit: the drysuit when both arrive, which
 * is the answer `recordRentalFit` gives the same post, so what a diver is
 * charged for at checkout is what goes on their packing list.
 */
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

/**
 * The choice a stored fit reads as, or `own_wetsuit` for a diver with no fit.
 * A rented suit is read first and the drysuit before the wetsuit, the same
 * order `recordRentalFit` resolves a post asking for both: a drysuit is the more
 * demanding suit, and its consequences are the safer default.
 */
function suitChoiceOf(fit: Partial<SuitFlags> | null | undefined): SuitChoice {
  if (fit?.rentsDrysuit) return "rents_drysuit";
  if (fit?.divesDry) return "own_drysuit";
  if (fit?.rentsWetsuit) return "rents_wetsuit";
  return "own_wetsuit";
}

/**
 * The choice a fit form opens on: the stored one, or — for a diver with no fit
 * on file — the wetsuit the shop rents, which is the default the two ticks it
 * replaced started from (`defaultRented`). A shop that rents no wetsuit opens
 * on the diver's own.
 */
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

/**
 * The suit columns a fit form's posted `suit` states, or **nothing** for a
 * post that carries no valid choice — never three `false`s, which would be a
 * claim ("own wetsuit") the diver did not make. `recordRentalFit` leaves an
 * absent column as it is.
 */
export function suitFlagsFromPost(value: unknown): Partial<SuitFlags> {
  const choice = parseSuitChoice(value);
  return choice ? suitFlags(choice) : {};
}

/**
 * The suit choices a fit form offers this diver: the two "own" answers always,
 * a rental only while the shop's catalog offers that suit — **and the diver's
 * stored choice whatever the catalog says**.
 *
 * That last clause is issue #1755's rule applied to a radio. A shop that drops
 * drysuits keeps every diver's `rents_drysuit` (a catalog edit is not the diver
 * speaking), so a form that left the option out would post the diver's answer
 * as a different one on their next save. Kept on the list, it stays selected and
 * saves unchanged; the packing list already marks the piece as no longer
 * rented (`PrepPiece.notOffered`).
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

/**
 * Whether a diver may ask for enriched air on *this* departure: the shop fills
 * nitrox, **and** the course being taught permits it
 * (`courses.nitrox_compatible`).
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "nitroxAvailableOn".
 */
export function nitroxAvailableOn(
  rentalItems: readonly string[],
  course: { nitroxCompatible: boolean } | null | undefined,
): boolean {
  return shopOffersNitrox(rentalItems) && (course?.nitroxCompatible ?? true);
}

/**
 * Whether to ask this diver for a nitrox card they have not been asked for yet.
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "nitroxCardWanted".
 */
export function nitroxCardWanted(
  rentalItems: readonly string[],
  course: { nitroxCompatible: boolean } | null | undefined,
  card: { verified: boolean; onFile: boolean },
): boolean {
  return nitroxAvailableOn(rentalItems, course) && !card.verified && !card.onFile;
}

/**
 * The pieces of a fit that have a **size to record**, in canonical order.
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "SIZED_RENTAL_KINDS".
 */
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

/**
 * How long a rental-fit text field may be, for **every** writer of
 * `rental_fit_profiles`.
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "RENTAL_FIT_TEXT_LIMITS".
 */
export const RENTAL_FIT_TEXT_LIMITS = { size: 40, weightPreference: 120 } as const;

/**
 * Which `rental_fit_profiles` column records each sized kind's size.
 *
 * Written down once because two writers now need it: the fit editor, which
 * knows the column from the field a staffer typed into, and the evening's
 * "keep it", which knows only that a **BCD** came back a
 * size up. A second map would be one rename away from a save that silently
 * wrote a wetsuit size into the boot column.
 */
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

/**
 * The sized fit kind one tracked gear unit answers for, or null when the unit
 * has no size to learn from.
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "sizedRentalKindOfGearKind".
 */
export function sizedRentalKindOfGearKind(gearKind: string): SizedRentalKind | null {
  switch (gearKind) {
    case "bcd":
      return "bcd";
    case "wetsuit":
      return "wetsuit";
    case "boots":
      return "boots";
    case "fins":
      return "fins";
    case "weights":
      return "weights";
    case "drysuit":
      return "drysuit";
    case "hood":
      return "hood";
    case "gloves":
      return "gloves";
    default:
      return null;
  }
}

/**
 * The half of a stored fit this file reasons about: what the diver rents, and
 * the sizes recorded against it. Declared structurally rather than imported
 * from `src/db`, which `src/lib` may not reach — a `rental_fit_profiles` row
 * satisfies it as-is.
 */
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
  /**
   * When a fit was last *stated*. An explicit null means the row exists for
   * something other than a fit — today, only to carry the diver's free-text
   * note, which has been saved on its own since issue 627. `undefined` reads as
   * stated, so a caller building a fit by hand is never silently dropped.
   * See `rental_fit_profiles.fit_stated_at` in schema.ts.
   */
  fitStatedAt?: Date | null;
};

/**
 * Whether a diver's fit is actually usable, as a **code** — never a word.
 *
 * `not_recorded` and `incomplete` are deliberately different facts: nobody has
 * asked this diver anything, versus somebody asked and half of it is still
 * blank. The surface picks the words (`src/i18n/rental-labels.ts`).
 */
export type RentalFitCompleteness =
  | { state: "not_recorded" }
  | { state: "complete" }
  | { state: "incomplete"; missing: SizedRentalKind[] };

/** Blank, whitespace, and absent are the same thing: no size on file. */
function recorded(value: string | null | undefined): boolean {
  return Boolean(value?.trim());
}

/**
 * **A fit is complete when every item the diver rents has the size it needs.**
 *
 * Why, at length: `docs/engineering/code-notes/lib-gear-rentals.md`, "rentalFitCompleteness".
 */
export function rentalFitCompleteness(
  fit: RentalFitSizes | null | undefined,
  offeredKinds?: readonly string[],
  participantType?: ParticipantType | null,
): RentalFitCompleteness {
  // Nothing to rent is nothing to size: a rider stays aboard, so neither "no
  // fit on file" nor a dive size they once gave is a gap on this seat.
  if (participantType !== undefined && !rentsGear(participantType)) return { state: "complete" };
  // A row that exists only to hold the diver's note is not an incomplete fit —
  // it is no fit at all, and reading it as incomplete would nag staff about
  // missing sizes for a diver who never asked to rent anything. `fitStatedAt`
  // is the whole difference: since #1793 the columns default to false, so an
  // unstated row claims nothing, and this guard is what keeps "nobody asked"
  // from reading as "asked, and takes none of it".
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

/**
 * **The size on file for one sized item**, trimmed, or null when there is
 * none.
 *
 * Written for the recall sentence D14 asks for (ADR
 * 20260904-reef-all-the-way-down): "Keiko kept your BCD at M after your last
 * trip." names a size the shop is *actually holding*, and the only way to say
 * that honestly is to read the column the register would be packed from — never
 * a value the page composed. A blank column therefore renders nothing rather
 * than a claim.
 *
 * Fins and boots read their own size columns, matching the packing list.
 */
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
 * The core kit that makes up a "set", including the dive computer (H-20260724-initial-gear-policy-sizing,
 * reconfirmed 2026-08-02 — HD-9). A shop usually prices these six as one
 * cheaper bundle; a diver who takes all of them is quoted the set. A diver
 * taking a partial set (bringing their own dive computer, say) is quoted
 * whichever is cheaper — the set price or the sum of the pieces they
 * actually take — so skipping a piece never costs more than the full set
 * would have; see {@link quoteRentalFit}. The `gopro` add-on and nitrox are
 * always priced on their own, never folded into the set.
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

export type CoreRentalKind = (typeof CORE_RENTAL_KINDS)[number];

/**
 * A shop's rental price list, all in minor units (cents). Nothing here is an
 * inventory or an allocation — it is only what a diver is quoted for the gear
 * they choose (the fleet itself lives on the gear register, `src/lib/gear/gear.ts`,
 * and never feeds a quote). Every field is optional: a shop that prices
 * nothing online keeps the "ask the shop" behaviour, and an item with no
 * price simply isn't quoted.
 */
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
  /**
   * What the same picks would have cost billed piece by piece — the figure a
   * surface strikes through when the set price won. Equal to
   * `subtotalCents` whenever no set discount applied, so a caller can compare
   * the two rather than having to re-derive the discount itself.
   */
  listSubtotalCents: number;
  /** `listSubtotalCents - subtotalCents`; `0` when the set price didn't win. */
  setSavingsCents: number;
  /**
   * A gear item the diver chose that the shop hasn't priced online, so it is
   * absent from the quote and settled at the shop. Lets a surface say "plus a
   * few items priced at the shop" instead of quoting a misleadingly low total.
   */
  unpricedKinds: RentableItemKind[];
};

/**
 * What a diver is quoted for the gear they picked. Any core items taken are
 * billed at whichever is cheaper: the shop's discounted set price, or the sum
 * of just those pieces' per-item prices — so a diver who skips one core piece
 * (bringing their own dive computer, say) is never charged more than the full
 * set would have cost, and still keeps the set discount on the rest (H-20260724-initial-gear-policy-sizing,
 * HD-9). That comparison only runs when every rented core piece has a
 * per-item price; otherwise the shop hasn't priced enough of the pick to
 * compare, and each priced piece is billed on its own. The GoPro add-on and
 * nitrox are always separate. Items the shop hasn't priced are left off the
 * total and reported in `unpricedKinds`, so a quote is never silently short.
 * `plannedDives` scales the per-dive nitrox surcharge.
 */
export function quoteRentalFit(
  pricing: RentalPricing,
  fit: {
    rentedKinds: readonly RentableItemKind[];
    /**
     * The kinds this shop actually stocks (its rental catalog). The "set" is
     * every core item the shop offers, so a shop that doesn't stock a given
     * core item still reaches its set with the core it does stock — and set
     * eligibility never depends on an item the diver can't pick.
     */
    offeredKinds: readonly RentableItemKind[];
    wantsNitrox: boolean;
    plannedDives: number;
  },
): RentalQuote {
  const rented = new Set(fit.rentedKinds);
  const offered = new Set(fit.offeredKinds);
  const lines: RentalQuoteLine[] = [];
  const unpricedKinds: RentableItemKind[] = [];

  // What the core pieces would have cost one by one, carried alongside the
  // lines so a surface can strike it through when the set price won. Starts
  // level with the lines and only diverges on the set branch below.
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
