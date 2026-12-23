import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { writeTargetPersonId } from "@/db/people/people";
import {
  bookings,
  includingRemoved,
  people,
  peopleWithRemoved,
  type rentalFitItem,
  rentalFitProfiles,
  shops,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { seatName } from "@/lib/bookings/held-seat";
import type { RentalFitSizeText, RentalFitWeightPreferenceText } from "@/lib/gear/rental-fit-text";
import {
  NOTHING_RENTED,
  offeredRentalFitFields,
  RENTABLE_ITEMS,
  type RentableItemKind,
  type RentalFitField,
  SIZED_RENTAL_FIT_COLUMN,
  type SizedRentalKind,
  toRentableKinds,
} from "@/lib/gear/rentals";
import { trimmedOrNull } from "@/lib/platform/text";
import { recordFrom } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import type { PrepDiver } from "@/lib/trips/dive-prep";
import { verifiedNitroxPersonIds } from "./nitrox";

export type RentalFitInput = {
  shopId: string;
  personId: string;
  /** Optional like the sizes: omitted leaves the answer; derived flags are narrowed to the catalog by `flagUpdates`. */
  rentsBcd?: boolean;
  rentsRegulator?: boolean;
  rentsWetsuit?: boolean;
  rentsMask?: boolean;
  rentsFins?: boolean;
  rentsWeights?: boolean;
  rentsDiveComputer?: boolean;
  rentsGopro?: boolean;
  rentsDrysuit?: boolean;
  rentsHood?: boolean;
  rentsGloves?: boolean;
  rentsTorch?: boolean;
  rentsSmb?: boolean;
  bcdSize?: RentalFitSizeText;
  wetsuitSize?: RentalFitSizeText;
  drysuitSize?: RentalFitSizeText;
  hoodSize?: RentalFitSizeText;
  gloveSize?: RentalFitSizeText;
  bootSize?: RentalFitSizeText;
  finSize?: RentalFitSizeText;
  weightPreference?: RentalFitWeightPreferenceText;
  /** In a drysuit, own or rented (H-20260916-rental-fit-describe-shop); omitted leaves it. Written only via {@link suitUpdates}. */
  divesDry?: boolean;
  note?: string;
};

/**
 * Only the `rents_*` columns this shop's catalog offers: an unrendered checkbox posts nothing and would read as
 * false. Re-derived here, not by each of four forms (as `setBookingNitrox` does). A re-added item gets the diver's
 * old answer back; clearing belongs in the settings change.
 */
function flagUpdates(
  input: RentalFitInput,
  offered: Set<RentalFitField>,
): Partial<Record<RentalFitField, boolean>> {
  const flags: Partial<Record<RentalFitField, boolean>> = {};
  for (const item of RENTABLE_ITEMS) {
    const value = input[item.field];
    if (value !== undefined && offered.has(item.field)) flags[item.field] = value;
  }
  return flags;
}

/**
 * One diver, one suit (H-20260916-rental-fit-describe-shop), held in the writer; check constraints refuse the rest.
 * A drysuit clears the wetsuit and a wetsuit the drysuit; both keeps the drysuit (its weight advice is never short);
 * saying nothing changes nothing.
 */
function suitUpdates(
  input: RentalFitInput,
  flags: Partial<Record<RentalFitField, boolean>>,
): { rentsWetsuit?: boolean; rentsDrysuit?: boolean; divesDry?: boolean } {
  if (flags.rentsDrysuit === true || input.divesDry === true) {
    return { rentsWetsuit: false, divesDry: true };
  }
  if (flags.rentsWetsuit === true || input.divesDry === false) {
    return { rentsDrysuit: false, divesDry: false };
  }
  return {};
}

/** The shop's catalog, or null when the shop row cannot be read: a missing row is a refusal, not an empty catalog. */
async function fitWritingContext(db: AppDb, shopId: string) {
  const [shop] = await db
    .select({ rentalItems: shops.rentalItems })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop) return null;
  return { offered: offeredRentalFitFields(shop.rentalItems ?? []) };
}

/** The size columns the caller actually named, trimmed; the rest stay as they are. */
function sizeUpdates(input: RentalFitInput) {
  const sizes = {
    bcdSize: input.bcdSize,
    wetsuitSize: input.wetsuitSize,
    drysuitSize: input.drysuitSize,
    hoodSize: input.hoodSize,
    gloveSize: input.gloveSize,
    bootSize: input.bootSize,
    finSize: input.finSize,
    weightPreference: input.weightPreference,
  };
  return Object.fromEntries(
    Object.entries(sizes)
      .filter(([, value]) => value !== undefined)
      .map(([column, value]) => [column, trimmedOrNull(value)]),
  );
}

/** A fit is a living preference: it upserts. The person lookup keeps a copied URL inside its tenant. */
export async function recordRentalFit(db: AppDb, requested: RentalFitInput) {
  // A record merged away while a form was open takes the fit on the kept one.
  const personId = await writeTargetPersonId(db, requested.shopId, requested.personId);
  if (!personId) return null;
  const input = { ...requested, personId };

  const context = await fitWritingContext(db, input.shopId);
  if (!context) return null;
  const { offered } = context;
  const flags = flagUpdates(input, offered);
  const values = {
    // Only pieces this shop rents; a dropped item keeps the diver's answer (`flagUpdates`).
    ...flags,
    // After the flags, so the one-suit rule overrides a post that asked for
    // two (`suitUpdates`).
    ...suitUpdates(input, flags),
    // Each size only when carried: a shop with an item off posts none, and null would erase the diver's size.
    ...sizeUpdates(input),
    // This writer is the stated fit; `recordRentalFitNote` never sets it, keeping a note-only row off the packing list.
    fitStatedAt: nowDate(),
    updatedAt: nowDate(),
  };
  // The note only when the form carries it, or a boot-size nudge would delete it.
  const withNote =
    input.note === undefined ? values : { ...values, note: trimmedOrNull(input.note) };
  const [profile] = await db
    .insert(rentalFitProfiles)
    .values({ shopId: input.shopId, personId: input.personId, ...withNote })
    .onConflictDoUpdate({
      target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
      set: withNote,
    })
    .returning();
  return profile ?? null;
}

/** Save the diver's note to the crew alone, never blanking sizes; empty clears it. Same tenant proof as `recordRentalFit`. */
export async function recordRentalFitNote(
  db: AppDb,
  requested: { shopId: string; personId: string; note: string },
) {
  // A record merged away while a form was open takes the note on the kept one.
  const personId = await writeTargetPersonId(db, requested.shopId, requested.personId);
  if (!personId) return null;
  const input = { ...requested, personId };

  // Never `fitStatedAt`: a note-only row must stay off the packing list.
  const values = { note: trimmedOrNull(input.note), updatedAt: nowDate() };
  const [profile] = await db
    .insert(rentalFitProfiles)
    // Insert only: a new row claims no piece (`NOTHING_RENTED`); an existing profile's answers stay.
    .values({ shopId: input.shopId, personId: input.personId, ...NOTHING_RENTED, ...values })
    .onConflictDoUpdate({
      target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
      set: values,
    })
    .returning();
  return profile ?? null;
}

/** A fit-keep's answers, for the shop home's notice map (`NoticeCodeOf`). */
export type ConfirmRentalFitOutcome = "saved" | "unknown_person" | "invalid";

/**
 * Keep the size that actually went out: the only writer of `fit_confirmed_*`, stamping `fit_stated_at` and the item
 * (`fitConfirmationForDiver` needs all three). Never clears `needs_staff_fit_at`: a wrongly-cleared flag puts a diver
 * in unchecked gear. Returns codes.
 */
export async function confirmRentalFitSize(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    kind: SizedRentalKind;
    size: string;
    /** The staff member whose call it was. Attribution, not authorization. */
    confirmedByPersonId: string;
    now?: Date;
  },
): Promise<ConfirmRentalFitOutcome> {
  const size = input.size.trim();
  if (!size) return "invalid";
  // The same tenant proof `recordRentalFit` makes: a copied id must not write a
  // fit into another shop's record.
  const [person] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .limit(1);
  if (!person) return "unknown_person";

  const at = input.now ?? nowDate();
  const values = {
    [SIZED_RENTAL_FIT_COLUMN[input.kind]]: size,
    fitStatedAt: at,
    fitConfirmedAt: at,
    fitConfirmedBy: input.confirmedByPersonId,
    fitConfirmedItem: input.kind,
    updatedAt: at,
  };
  await db
    .insert(rentalFitProfiles)
    // Insert only: a new row claims no piece beyond the one confirmed (`NOTHING_RENTED`).
    .values({ shopId: input.shopId, personId: input.personId, ...NOTHING_RENTED, ...values })
    .onConflictDoUpdate({
      target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
      set: values,
    });
  return "saved";
}

/**
 * Flag for hands-on fitting when a size is out of stock (H-20260724-initial-gear-policy-sizing); any staff may, since
 * it never overwrites the request. Null with no fit on file (prep lists those under `diversWithIncompleteFit`).
 */
export async function setNeedsStaffFit(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    needed: boolean;
    note?: string;
    /** The staff member raising or clearing it — attribution, not authorization. */
    byPersonId?: string;
  },
) {
  const [profile] = await db
    .update(rentalFitProfiles)
    .set({
      needsStaffFitAt: input.needed ? nowDate() : null,
      needsStaffFitNote: input.needed ? trimmedOrNull(input.note) : null,
      needsStaffFitBy: input.needed ? (input.byPersonId ?? null) : null,
      updatedAt: nowDate(),
    })
    .where(
      and(
        eq(rentalFitProfiles.shopId, input.shopId),
        eq(rentalFitProfiles.personId, input.personId),
      ),
    )
    .returning();
  return profile ?? null;
}

/** The `rental_fit_item` enum, equal to `SIZED_RENTAL_KINDS`. */
export type RentalFitItem = (typeof rentalFitItem.enumValues)[number];

/** Who kept which piece and when, or null unless all three are on file (erasure nulls the keeper). Not in {@link toDiverRentalFit}. */
export async function fitConfirmationForDiver(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<{ staffFullName: string; item: RentalFitItem; confirmedAt: Date } | null> {
  const [row] = await db
    .select({
      confirmedAt: rentalFitProfiles.fitConfirmedAt,
      item: rentalFitProfiles.fitConfirmedItem,
      staffFullName: peopleWithRemoved.fullName,
    })
    .from(rentalFitProfiles)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, rentalFitProfiles.fitConfirmedBy),
    )
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
    .limit(1);
  if (!row?.confirmedAt || !row.item || !row.staffFullName) return null;
  return { staffFullName: row.staffFullName, item: row.item, confirmedAt: row.confirmedAt };
}

/** The fit as the diver may see it: explicitly projected, so staff-only columns never reach a capability-link page. */
export type DiverRentalFit = {
  rentsBcd: boolean;
  rentsRegulator: boolean;
  rentsWetsuit: boolean;
  rentsMask: boolean;
  rentsFins: boolean;
  rentsWeights: boolean;
  rentsDiveComputer: boolean;
  rentsGopro: boolean;
  rentsDrysuit: boolean;
  rentsHood: boolean;
  rentsGloves: boolean;
  rentsTorch: boolean;
  rentsSmb: boolean;
  bcdSize: string | null;
  wetsuitSize: string | null;
  /** The diver's own answer, so it crosses the boundary. */
  drysuitSize: string | null;
  /** The diver's own answers on their own form, like the drysuit size (H-20261007-hood-glove-sizes). */
  hoodSize: string | null;
  gloveSize: string | null;
  bootSize: string | null;
  finSize: string | null;
  weightPreference: string | null;
  /** Their own answer about what they wear (H-20260916-rental-fit-describe-shop), read back into the suit choice. */
  divesDry: boolean;
  /** The diver's own words to the crew — theirs to read and rewrite. */
  note: string | null;
  /** Null for a note-only row; `/ready` reads it for "Gear and setup". */
  fitStatedAt: Date | null;
};

export function toDiverRentalFit(
  profile: Awaited<ReturnType<typeof getRentalFit>>,
): DiverRentalFit | null {
  if (!profile) return null;
  return {
    rentsBcd: profile.rentsBcd,
    rentsRegulator: profile.rentsRegulator,
    rentsWetsuit: profile.rentsWetsuit,
    rentsMask: profile.rentsMask,
    rentsFins: profile.rentsFins,
    rentsWeights: profile.rentsWeights,
    rentsDiveComputer: profile.rentsDiveComputer,
    rentsGopro: profile.rentsGopro,
    rentsDrysuit: profile.rentsDrysuit,
    rentsHood: profile.rentsHood,
    rentsGloves: profile.rentsGloves,
    rentsTorch: profile.rentsTorch,
    rentsSmb: profile.rentsSmb,
    bcdSize: profile.bcdSize,
    wetsuitSize: profile.wetsuitSize,
    drysuitSize: profile.drysuitSize,
    hoodSize: profile.hoodSize,
    gloveSize: profile.gloveSize,
    bootSize: profile.bootSize,
    finSize: profile.finSize,
    weightPreference: profile.weightPreference,
    divesDry: profile.divesDry,
    note: profile.note,
    fitStatedAt: profile.fitStatedAt,
  };
}

export async function getRentalFit(db: AppDb, shopId: string, personId: string) {
  const [profile] = await db
    .select()
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
    .limit(1);
  return profile ?? null;
}

/**
 * The prep checklist's one read: roster, fits, and live nitrox verification. A held seat (glossary "Held seat")
 * carries its booked name and nothing of the matched diver's, with `identityHeld` set.
 */
export async function listTripPrepDivers(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<PrepDiver[]> {
  return (await listTripPrepDiversByTrip(db, shopId, [tripId])).get(tripId) ?? [];
}

export async function listTripPrepDiversByTrip(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, PrepDiver[]>> {
  const rows = await db
    .select({
      booking: bookings,
      person: peopleWithRemoved,
      fit: rentalFitProfiles,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .leftJoin(
      rentalFitProfiles,
      and(
        eq(rentalFitProfiles.personId, bookings.personId),
        eq(rentalFitProfiles.shopId, bookings.shopId),
      ),
    )
    .where(
      and(eq(bookings.shopId, shopId), inArray(bookings.tripId, [...tripIds]), seatNotCancelled),
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(bookings.id));

  const certified = await verifiedNitroxPersonIds(db, shopId);
  const byTrip = new Map<string, PrepDiver[]>();
  for (const row of rows) {
    const identityHeld = row.booking.identityUnconfirmedAt !== null;
    const divers = byTrip.get(row.booking.tripId) ?? [];
    divers.push({
      bookingId: row.booking.id,
      personId: row.person.id,
      fullName: seatName(row.person.fullName, row.booking),
      fit: identityHeld ? null : row.fit,
      wantsNitrox: row.booking.wantsNitrox,
      hasVerifiedNitroxCard: !identityHeld && certified.has(row.person.id),
      identityHeld,
      // A confirmed seat's fit already carries what it rents; only a held
      // seat, whose fit is never written, needs the booking's own list.
      paidRentalKinds: identityHeld ? paidKinds(row.booking.paidRentalKinds) : [],
      lastDivedBand: row.booking.lastDivedBand,
      hotelPickupLocation: row.booking.hotelPickupLocation,
      pickupTime: row.booking.pickupTime,
      dietaryNote: row.booking.dietaryNote,
      participantType: row.booking.participantType,
    });
    byTrip.set(row.booking.tripId, divers);
  }
  return byTrip;
}

/** The stored list narrowed to rentable kinds: never nitrox, never a stranger. */
function paidKinds(values: readonly string[]): RentableItemKind[] {
  return toRentableKinds(values).filter((kind): kind is RentableItemKind => kind !== "nitrox");
}

/** Keep the paid rental pieces on the booking (`bookings.paid_rental_kinds`); a held seat writes no fit. Tenant-scoped. */
export async function recordPaidRentalKinds(
  db: AppDb,
  input: { shopId: string; bookingId: string; kinds: readonly string[] },
): Promise<boolean> {
  const written = await db
    .update(bookings)
    .set({ paidRentalKinds: paidKinds(input.kinds) })
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .returning({ id: bookings.id });
  return written.length > 0;
}

/** On "same person": the paid pieces become the confirmed diver's fit; refused while still held. */
export async function applyPaidRentalKindsToFit(
  db: AppDb,
  input: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [booking] = await db
    .select({ personId: bookings.personId, paidRentalKinds: bookings.paidRentalKinds })
    .from(bookings)
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .limit(1);
  if (!booking) return false;
  const paid = new Set<string>(paidKinds(booking.paidRentalKinds));
  if (paid.size === 0) return false;
  const rents = recordFrom(
    RENTABLE_ITEMS.map((item) => item.field),
    (field) => RENTABLE_ITEMS.some((item) => item.field === field && paid.has(item.kind)),
  );
  const profile = await recordRentalFit(db, {
    shopId: input.shopId,
    personId: booking.personId,
    ...rents,
  });
  return profile !== null;
}

/** Fits for a trip's roster keyed by booking; a held seat maps to null. */
export async function rentalFitByBooking(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({
      bookingId: bookings.id,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      fit: rentalFitProfiles,
    })
    .from(bookings)
    .leftJoin(
      rentalFitProfiles,
      and(
        eq(rentalFitProfiles.personId, bookings.personId),
        eq(rentalFitProfiles.shopId, bookings.shopId),
      ),
    )
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId), seatNotCancelled));
  return new Map(
    rows.map((row) => [row.bookingId, row.identityUnconfirmedAt === null ? row.fit : null]),
  );
}

/** Divers whose fit still asks for a piece no longer rented (H-20260916-rental-fit-describe-shop); read-only. */
export async function countFitsAskingForDroppedItems(
  db: AppDb,
  shopId: string,
  rentalItems: readonly string[],
): Promise<number> {
  const offered = new Set<string>(toRentableKinds(rentalItems));
  const dropped = RENTABLE_ITEMS.filter((item) => !offered.has(item.kind));
  if (dropped.length === 0) return 0;
  const [row] = await db
    .select({ value: count() })
    .from(rentalFitProfiles)
    .innerJoin(people, eq(people.id, rentalFitProfiles.personId))
    .where(
      and(
        eq(rentalFitProfiles.shopId, shopId),
        eq(people.shopId, shopId),
        or(...dropped.map((item) => eq(rentalFitProfiles[item.field], true))),
      ),
    );
  return row?.value ?? 0;
}
