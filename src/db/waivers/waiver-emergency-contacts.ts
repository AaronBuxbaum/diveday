import { and, eq, isNotNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, includingRemoved, peopleWithRemoved } from "@/db/schema";
import { readEmergencyContact } from "@/lib/messages/contact";

/** Optional emergency contact captured alongside the waiver, stored on the person. */
export type EmergencyContactInput = { name?: string; phone?: string };

/** Write the emergency contact as a pair or not at all (`readEmergencyContact`); blanks never wipe. Reached via the booking. */
export async function saveEmergencyContact(
  db: DbExecutor,
  bookingId: string,
  contact: EmergencyContactInput,
): Promise<void> {
  const submitted = readEmergencyContact(contact);
  if (submitted.kind !== "pair") return;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [booking] = await db
    .select({ personId: bookings.personId, identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  // A held seat's link may be in someone else's hands: never write onto the
  // diver record it was matched to until staff confirm who it is.
  if (!booking || booking.identityUnconfirmedAt) return;
  await db.update(peopleWithRemoved).set(patch).where(eq(peopleWithRemoved.id, booking.personId));
}

/** The contact the bearer page may show; blank and `held` on a held seat (`identity_unconfirmed_at`). */
export async function getEmergencyContactForBearer(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<{ name: string | null; phone: string | null; held: boolean } | null> {
  const [row] = await db
    .select({
      name: peopleWithRemoved.emergencyContactName,
      phone: peopleWithRemoved.emergencyContactPhone,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  if (row.identityUnconfirmedAt) return { name: null, phone: null, held: true };
  return { name: row.name, phone: row.phone, held: false };
}

/** The same person-level contact read used by a waiver with no booking. */
export async function getEmergencyContactForPerson(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<{ name: string | null; phone: string | null } | null> {
  const [row] = await db
    .select({
      name: peopleWithRemoved.emergencyContactName,
      phone: peopleWithRemoved.emergencyContactPhone,
    })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** Save a booking diver's emergency contact, shop-scoped; pair-or-nothing (`readEmergencyContact`), false when refused. */
export async function recordBookingEmergencyContact(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    name?: string;
    phone?: string;
    /** A bearer on a held seat never writes the matched record; staff write the seat's own contact. */
    actor: "bearer" | "staff";
  },
): Promise<boolean> {
  const submitted = readEmergencyContact(input);
  if (submitted.kind !== "pair") return false;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [booking] = await db
    .select({ personId: bookings.personId, identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!booking) return false;
  if (booking.identityUnconfirmedAt) {
    if (input.actor === "bearer") return false;
    // A held seat's contact goes on the booking, never the matched record.
    const [held] = await db
      .update(bookings)
      .set({
        heldEmergencyContactName: submitted.name,
        heldEmergencyContactPhone: submitted.phone,
      })
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          isNotNull(bookings.identityUnconfirmedAt),
        ),
      )
      .returning({ id: bookings.id });
    return Boolean(held);
  }
  const [updated] = await db
    .update(peopleWithRemoved)
    .set(patch)
    // Shop restated: the read proved the booking is this shop's, not that its `person_id` is (bearer-reached write).
    .where(
      and(eq(peopleWithRemoved.id, booking.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .returning({ id: peopleWithRemoved.id });
  return Boolean(updated);
}

/** Person-level emergency contact without a booking; pair-or-nothing. */
export async function recordPersonEmergencyContact(
  db: DbExecutor,
  input: { shopId: string; personId: string; name?: string; phone?: string },
): Promise<boolean> {
  const submitted = readEmergencyContact(input);
  if (submitted.kind !== "pair") return false;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [updated] = await db
    .update(peopleWithRemoved)
    .set(patch)
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .returning({ id: peopleWithRemoved.id });
  return Boolean(updated);
}
