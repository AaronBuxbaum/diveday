import type { RecapPulseCategory } from "@/lib/after-the-dive/recap-pulse-category";

export type { RecapPulseCategory } from "@/lib/after-the-dive/recap-pulse-category";

import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  recapPulseCategory,
  recapPulses,
  tripsWithDeleted,
} from "@/db/schema/index";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

/**
 * The private pulse is never public and never moves the shop's rating. Shop,
 * trip and person come from the booking row, never the caller.
 */

/** Enforced server-side: the textarea's `maxLength` is no bound on what arrives. */
export const MAX_RECAP_PULSE_NOTE_LENGTH = 280;

/** Every category, in the order the form offers them and the panel words them. */
export const RECAP_PULSE_CATEGORIES = recapPulseCategory.enumValues;

export type OwnRecapPulse = {
  categories: RecapPulseCategory[];
  note: string | null;
};

export type OpenRecapPulse = {
  id: string;
  categories: RecapPulseCategory[];
  note: string | null;
  createdAt: Date;
  diverName: string;
  personId: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
};

export type SubmitRecapPulseResult =
  | { ok: true; withdrawn: boolean }
  | { ok: false; reason: "not_found" | "did_not_dive" | "empty" };

/** A posted list narrowed to real category codes, deduped, order preserved. */
export function parseRecapPulseCategories(values: readonly unknown[]): RecapPulseCategory[] {
  return RECAP_PULSE_CATEGORIES.filter((category) => values.includes(category));
}

function normalizeNote(note: string | null | undefined): string | null {
  const trimmed = (note ?? "").trim().slice(0, MAX_RECAP_PULSE_NOTE_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * An empty category list withdraws the pulse (soft delete, freeing the partial
 * unique index); with nothing to withdraw it answers `empty`.
 */
export async function submitRecapPulse(
  db: AppDb,
  input: {
    bookingId: string;
    categories: readonly RecapPulseCategory[];
    note?: string | null;
  },
): Promise<SubmitRecapPulseResult> {
  if (!isUuid(input.bookingId)) return { ok: false, reason: "not_found" };
  const categories = parseRecapPulseCategories(input.categories);
  const note = normalizeNote(input.note);
  const now = nowDate();

  return db.transaction(async (tx) => {
    const [booking] = await tx
      .select({
        shopId: bookings.shopId,
        tripId: bookings.tripId,
        personId: bookings.personId,
        status: bookings.status,
      })
      .from(bookings)
      .where(eq(bookings.id, input.bookingId))
      .limit(1);
    if (!booking) return { ok: false, reason: "not_found" };
    if (booking.status === "cancelled" || booking.status === "no_show") {
      return { ok: false, reason: "did_not_dive" };
    }

    const [live] = await tx
      .select({ id: recapPulses.id })
      .from(recapPulses)
      .where(and(eq(recapPulses.bookingId, input.bookingId), isNull(recapPulses.deletedAt)))
      .limit(1);

    if (categories.length === 0) {
      if (!live) return { ok: false, reason: "empty" };
      await tx
        .update(recapPulses)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(recapPulses.id, live.id));
      return { ok: true, withdrawn: true };
    }

    // An upsert, so racing submits converge on one row. Revising clears
    // `addressed_at`: the shop dealt with the *old* words, not these.
    await tx
      .insert(recapPulses)
      .values({
        shopId: booking.shopId,
        bookingId: input.bookingId,
        tripId: booking.tripId,
        personId: booking.personId,
        categories: [...categories],
        note,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: recapPulses.bookingId,
        targetWhere: isNull(recapPulses.deletedAt),
        set: {
          categories: [...categories],
          note,
          addressedAt: null,
          addressedByPersonId: null,
          updatedAt: now,
        },
      });
    return { ok: true, withdrawn: false };
  });
}

export async function getRecapPulseForBooking(
  db: AppDb,
  bookingId: string,
): Promise<OwnRecapPulse | null> {
  if (!isUuid(bookingId)) return null;
  const [row] = await db
    .select({ categories: recapPulses.categories, note: recapPulses.note })
    .from(recapPulses)
    .where(and(eq(recapPulses.bookingId, bookingId), isNull(recapPulses.deletedAt)))
    .limit(1);
  // Re-narrowed on the way out: `categories` is jsonb, `$type<>` is compile-time
  // only, and the check constraint guards the array's length, not its members.
  return row ? { categories: parseRecapPulseCategories(row.categories), note: row.note } : null;
}

/** Newest first, the `recap_pulses_shop_open_idx` query verbatim. Bounded, not paged. */
export async function listOpenRecapPulses(
  db: AppDb,
  shopId: string,
  options: { limit?: number } = {},
): Promise<OpenRecapPulse[]> {
  const rows = await db
    .select({
      id: recapPulses.id,
      categories: recapPulses.categories,
      note: recapPulses.note,
      createdAt: recapPulses.createdAt,
      personId: recapPulses.personId,
      diverName: peopleWithRemoved.fullName,
      tripId: recapPulses.tripId,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
    })
    .from(recapPulses)
    // The tenant condition stated here, not only in the booking that `personId`
    // was copied from.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, recapPulses.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, recapPulses.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(
      and(
        eq(recapPulses.shopId, shopId),
        isNull(recapPulses.addressedAt),
        isNull(recapPulses.deletedAt),
      ),
    )
    .orderBy(desc(recapPulses.createdAt), asc(recapPulses.note), asc(recapPulses.id))
    .limit(options.limit ?? 20);
  // Re-narrowed for the same reason as the reader above.
  return rows.map((row) => ({ ...row, categories: parseRecapPulseCategories(row.categories) }));
}

/**
 * Idempotent, so a double tap is not a refusal. Shop ownership is proven on the
 * update, so a form naming another shop's pulse moves nothing.
 */
export async function markRecapPulseAddressed(
  db: AppDb,
  { shopId, pulseId, actorPersonId }: { shopId: string; pulseId: string; actorPersonId: string },
): Promise<boolean> {
  if (!isUuid(pulseId) || !isUuid(actorPersonId)) return false;
  const updated = await db
    .update(recapPulses)
    .set({
      addressedAt: nowDate(),
      addressedByPersonId: actorPersonId,
      updatedAt: nowDate(),
    })
    .where(
      and(
        eq(recapPulses.id, pulseId),
        eq(recapPulses.shopId, shopId),
        isNull(recapPulses.addressedAt),
        isNull(recapPulses.deletedAt),
      ),
    )
    .returning({ id: recapPulses.id });
  if (updated.length > 0) return true;
  // Nothing moved: already addressed (fine) or not this shop's (not fine).
  const [existing] = await db
    .select({ id: recapPulses.id })
    .from(recapPulses)
    .where(
      and(
        eq(recapPulses.id, pulseId),
        eq(recapPulses.shopId, shopId),
        isNull(recapPulses.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(existing);
}
