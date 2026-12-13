import { and, asc, desc, eq, gt, isNull, lte } from "drizzle-orm";
import { recapTokenFor } from "@/db/after-the-dive/recap-links";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { readCertificationEvidence } from "@/db/certifications/certification-evidence";
import type { AppDb, DbExecutor } from "@/db/client";
import { storedPhone } from "@/db/people/person-phone";
import { bookings, people, peopleWithRemoved, trips } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips";
import { recordPersonEmergencyContact } from "@/db/waivers/waivers";
import { readTripCredit } from "@/features/money/trip-credit";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import type { ShopCurrency } from "@/lib/money/money";
import { nowDate } from "@/lib/time/clock";

/**
 * **The signed-in diver's own page at one shop** (ADR 20261125-diver-sign-in):
 * what that shop already holds about them, read by the person a live diver
 * session names and nothing wider. Every read is keyed by this shop and this
 * person; the page never takes either from the URL.
 */
export async function readDiverProfile(
  db: AppDb,
  input: { shopId: string; personId: string; currency: ShopCurrency; now?: Date },
) {
  const now = input.now ?? nowDate();
  const [person] = await db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      phone: people.phone,
      emergencyContactName: people.emergencyContactName,
      emergencyContactPhone: people.emergencyContactPhone,
    })
    .from(people)
    .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!person) return null;
  const seat = (when: "upcoming" | "past") =>
    db
      .select({
        bookingId: bookings.id,
        tripId: trips.id,
        title: trips.title,
        startsAt: trips.startsAt,
      })
      .from(bookings)
      .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
      .where(
        and(
          eq(bookings.shopId, input.shopId),
          eq(bookings.personId, person.id),
          seatNotCancelled,
          // A held seat was matched on a guess; it is not this diver's until the desk confirms it.
          isNull(bookings.identityUnconfirmedAt),
          eq(trips.isRehearsal, false),
          when === "upcoming" ? gt(trips.startsAt, now) : lte(trips.startsAt, now),
        ),
      )
      .orderBy(
        when === "upcoming" ? asc(trips.startsAt) : desc(trips.startsAt),
        asc(trips.title),
        asc(trips.id),
      )
      .limit(when === "upcoming" ? 20 : 10);
  const [upcoming, past, cards, credit] = await Promise.all([
    seat("upcoming"),
    seat("past"),
    readCertificationEvidence(db, input.shopId, person.id),
    readTripCredit(db, input.shopId, person.id, input.currency),
  ]);
  return {
    person,
    upcoming,
    past,
    cards: [
      ...cards.certifications.map((card) => ({
        id: card.id,
        kind: "level" as const,
        level: card.level,
        agency: card.agency,
        verified: card.status === "verified",
      })),
      ...cards.specialtyCertifications.map((card) => ({
        id: card.id,
        kind: "specialty" as const,
        specialty: card.specialty,
        agency: card.agency,
        verified: card.status === "verified",
      })),
      ...cards.nitroxCertifications.map((card) => ({
        id: card.id,
        kind: "nitrox" as const,
        agency: card.agency,
        verified: card.status === "verified",
      })),
    ],
    credit: {
      balanceCents: credit.balanceCents ?? 0,
      entries: credit.entries
        .filter((entry) => entry.currency === input.currency)
        .slice(0, 10)
        .map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          amountCents: entry.amountCents,
          occurredAt: entry.occurredAt,
        })),
    },
  };
}

export type DiverProfile = NonNullable<Awaited<ReturnType<typeof readDiverProfile>>>;

/**
 * **Where a My profile trip row goes** (diver-public-02): the seat's own
 * trip-prep page (`/ready`) while it is ahead, its recap once it has sailed,
 * or null. Never the trip's sales page: the diver already holds the seat.
 *
 * The seat must be this session's person's own, at this shop, not cancelled
 * and not a held seat matched on a guess. The session already proved
 * the address the shop mails these links to (ADR 20261125-diver-sign-in), so
 * the link is the delivered one, the same URL a send would mail
 * (ux-over-hardening: do not make them prove it a second time).
 */
export async function openOwnTrip(
  db: AppDb,
  input: { shopId: string; personId: string; bookingId: string; now?: Date },
): Promise<string | null> {
  const now = input.now ?? nowDate();
  const [own] = await db
    .select({ startsAt: trips.startsAt })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        eq(bookings.personId, input.personId),
        isNull(bookings.identityUnconfirmedAt),
        seatNotCancelled,
      ),
    )
    .limit(1);
  if (!own) return null;
  if (own.startsAt <= now) {
    const recapToken = await recapTokenFor(db, input);
    return recapToken ? `/recap/${recapToken}` : null;
  }
  const issued = await issueBookingCapability(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    purpose: "readiness",
    expectedPersonId: input.personId,
    now,
    delivered: true,
  });
  return issued ? readinessLinkPath(issued.token) : null;
}

/**
 * The diver corrects the contact details they already gave: their phone and
 * their emergency contact. Their email is how they sign in, so it changes at
 * the shop. Written for the session's own person in the session's own shop.
 *
 * No link is withdrawn: the person typing is the one the shop sent them to,
 * proven by the session (ADR 20261125-diver-sign-in).
 */
export async function recordDiverOwnContact(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    phone: string;
    emergencyContactName: string;
    emergencyContactPhone: string;
  },
): Promise<"saved" | "emergency_pair"> {
  const name = input.emergencyContactName.trim();
  const phone = input.emergencyContactPhone.trim();
  // Both or neither: a name with no number is not a contact a crew can call.
  if (Boolean(name) !== Boolean(phone)) return "emergency_pair";
  await db
    .update(peopleWithRemoved)
    .set({ phone: await storedPhone(db, input.shopId, input.phone) })
    .where(
      and(
        eq(peopleWithRemoved.id, input.personId),
        eq(peopleWithRemoved.shopId, input.shopId),
        isNull(peopleWithRemoved.deletedAt),
      ),
    );
  if (name && phone) {
    await recordPersonEmergencyContact(db, {
      shopId: input.shopId,
      personId: input.personId,
      name,
      phone,
    });
  }
  return "saved";
}
