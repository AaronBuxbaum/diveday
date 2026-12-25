import { and, asc, desc, eq, gt, isNull, lte } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import {
  issueBookingCapability,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import {
  consumeBookingCapability,
  revokeBookingCapabilities,
} from "@/db/bookings/booking-capability-lifecycle";
import { readCertificationEvidence } from "@/db/certifications/certification-evidence";
import type { AppDb, DbExecutor } from "@/db/client";
import { authorizesNitroxFill } from "@/db/gear/nitrox";
import { getRentalFit } from "@/db/gear/rental-fit";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  bookings,
  cards,
  notificationDeliveries,
  people,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { diveDay } from "@/db/trips/dive-days";
import { seatNotCancelled } from "@/db/trips/trips";
import {
  getCurrentWaiverGeneration,
  getEmergencyContactForPerson,
  listSignedWaiversByPerson,
} from "@/db/waivers/waivers";
import type { DiverLocale } from "@/i18n/settings";
import { type LastGear, type RentableItemKind, toRentableKinds } from "@/lib/gear/rentals";
import {
  type NotificationProvider,
  notificationProviderSignal,
  recipientLocale,
} from "@/lib/messages/notifications";
import { toEmailOrNull } from "@/lib/people/email";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import {
  foldKnownDiverFacts,
  HANDOFF_OFFER_COOLDOWN_MS,
  HANDOFF_TTL_MS,
  handoffHref,
  type KnownDiverFact,
} from "./rules";

/** A handoff is a `booking_capabilities` row with purpose `handoff`, ten minutes long, consumed by its booking. Known facts are read only through it, never from a typed email, so the page cannot confirm an address is on file. */

export type KnownDiver = {
  bookingId: string;
  personId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  facts: KnownDiverFact[];
  /** Their last trip's gear, to start from; nitrox only while their card still authorizes a fill. */
  lastGear: LastGear | null;
};

export async function issueBookingHandoff(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    expectedPersonId?: string;
    expectedTripId?: string;
    now?: Date;
  },
) {
  const now = input.now ?? nowDate();
  return issueBookingCapability(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    purpose: "handoff",
    expectedPersonId: input.expectedPersonId,
    expectedTripId: input.expectedTripId,
    now,
    expiresAt: new Date(now.getTime() + HANDOFF_TTL_MS),
  });
}

/** Null covers every refusal at once (unknown, expired, consumed, another shop's): a public page must not say which. */
export async function readKnownDiver(
  db: AppDb,
  input: { shopId: string; token: string; now?: Date },
): Promise<KnownDiver | null> {
  const now = input.now ?? nowDate();
  const capability = await verifyBookingCapability(db, {
    token: input.token,
    purpose: "handoff",
    now,
  });
  if (!capability || capability.shopId !== input.shopId) return null;
  // A held seat's handoff speaks for a record staff have not matched to the link holder: nothing is pre-filled.
  const [seat] = await db
    .select({ identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(and(eq(bookings.id, capability.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!seat || seat.identityUnconfirmedAt) return null;
  const known = await readKnownPerson(db, {
    shopId: input.shopId,
    personId: capability.personId,
    now,
  });
  return known ? { ...known, bookingId: capability.bookingId } : null;
}

/** For the handoff once it proved who arrived, and for a signed-in diver (ADR 20261125-diver-sign-in). Null unless a live row of this shop. */
export async function readKnownPerson(
  db: AppDb,
  input: { shopId: string; personId: string; now?: Date },
): Promise<Omit<KnownDiver, "bookingId"> | null> {
  const now = input.now ?? nowDate();
  const [person] = await db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      phone: people.phone,
    })
    .from(people)
    .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!person) return null;
  const [evidence, waivers, template, rentalFit, emergencyContact, lastGear] = await Promise.all([
    readCertificationEvidence(db, input.shopId, person.id),
    listSignedWaiversByPerson(db, input.shopId, [person.id]),
    getCurrentWaiverGeneration(db, input.shopId),
    getRentalFit(db, input.shopId, person.id),
    getEmergencyContactForPerson(db, input.shopId, person.id),
    lastGearFor(db, { shopId: input.shopId, personId: person.id, now }),
  ]);
  return {
    personId: person.id,
    fullName: person.fullName,
    email: person.email,
    phone: person.phone,
    facts: foldKnownDiverFacts({
      certifications: evidence.certifications,
      waivers: waivers.get(person.id) ?? [],
      currentTemplateGeneration: template?.materialGeneration ?? null,
      rentalFit,
      emergencyContact,
      now,
    }),
    lastGear,
  };
}

/** Rental pieces from the latest sailed seat, and nitrox only when it asked and `authorizesNitroxFill` holds. A starting point, never a fill decision. */
export async function lastGearFor(
  db: DbExecutor,
  input: { shopId: string; personId: string; now: Date },
): Promise<LastGear | null> {
  const [last] = await db
    .select({ wantsNitrox: bookings.wantsNitrox, paidRentalKinds: bookings.paidRentalKinds })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.personId, input.personId),
        eq(bookings.participantType, "diver"),
        // A held seat's gear was chosen by whoever booked it, who may not be this person.
        isNull(bookings.identityUnconfirmedAt),
        diveDay(tripsWithDeleted),
        lte(tripsWithDeleted.startsAt, input.now),
      ),
    )
    .orderBy(desc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), desc(bookings.id))
    .limit(1);
  if (!last) return null;
  const rentedKinds = toRentableKinds(last.paidRentalKinds).filter(
    (kind): kind is RentableItemKind => kind !== "nitrox",
  );
  let nitrox = false;
  if (last.wantsNitrox) {
    const [card] = await db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "nitrox"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          authorizesNitroxFill,
        ),
      )
      .limit(1);
    nitrox = Boolean(card);
  }
  return nitrox || rentedKinds.length > 0 ? { nitrox, rentedKinds } : null;
}

/** Single use and idempotent. */
export async function consumeBookingHandoff(
  db: DbExecutor,
  input: { shopId: string; token: string; now?: Date },
): Promise<void> {
  await consumeBookingCapability(db, { ...input, purpose: "handoff" });
}

export type HandoffOfferOutcome = "sent" | "queued" | "failed" | "skipped";

/** When a typed lead email matches a live diver here, they get one email with a handoff (H-20260906-diveday-fill-already-knows b). The page never learns the answer; one an hour per person. Called from the form's blur only. */
export async function offerBookingHandoffByEmail(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    email: string;
    origin: string | null;
    requestLocale: DiverLocale;
    now?: Date;
  },
  options: { provider?: NotificationProvider } = {},
): Promise<HandoffOfferOutcome> {
  const now = input.now ?? nowDate();
  const email = toEmailOrNull(input.email);
  if (!email || !input.origin) return "skipped";
  const [match] = await db
    .select({
      personId: people.id,
      fullName: people.fullName,
      personEmail: people.email,
      personLocale: people.locale,
      bookingId: bookings.id,
      bookingTripId: bookings.tripId,
      shopName: shops.name,
      shopSlug: shops.slug,
      shopLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(people)
    .innerJoin(bookings, and(eq(bookings.personId, people.id), seatNotCancelled))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, people.shopId))
    .where(and(eq(people.shopId, input.shopId), eq(people.email, email)))
    .orderBy(desc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  if (!match?.personEmail) return "skipped";
  const { personEmail } = match;
  // Public departures only: a private one is not the shop's to announce.
  const [trip] = await db
    .select({ title: trips.title })
    .from(trips)
    .where(
      and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), eq(trips.isPrivate, false)),
    )
    .limit(1);
  if (!trip) return "skipped";
  // Per person over all their bookings; keyed on the newest booking, a fresh booking would reset it.
  const [recent] = await db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .innerJoin(bookings, eq(bookings.id, notificationDeliveries.bookingId))
    .where(
      and(
        eq(notificationDeliveries.shopId, input.shopId),
        eq(bookings.personId, match.personId),
        eq(notificationDeliveries.kind, "booking_handoff"),
        gt(notificationDeliveries.attemptedAt, new Date(now.getTime() - HANDOFF_OFFER_COOLDOWN_MS)),
      ),
    )
    .limit(1);
  if (recent) return "skipped";
  const result = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: input.shopId,
      bookingId: match.bookingId,
      expectedPersonId: match.personId,
      expectedTripId: match.bookingTripId,
      expectedEmail: match.personEmail,
    },
    async (tx) => {
      const issued = await issueBookingHandoff(tx, {
        shopId: input.shopId,
        bookingId: match.bookingId,
        expectedPersonId: match.personId,
        expectedTripId: match.bookingTripId,
        now,
      });
      if (!issued) return "skipped" as const;
      const delivery = await sendAndRecordNotification(
        tx,
        {
          kind: "booking_handoff",
          bookingId: match.bookingId,
          shopId: input.shopId,
          to: personEmail,
          locale: recipientLocale(match.personLocale ?? input.requestLocale, match.shopLocale),
          diverName: match.fullName,
          shopName: match.shopName,
          tripTitle: trip.title,
          bookingUrl: new URL(
            handoffHref(publicTripPath(match.shopSlug, input.tripId), issued.token),
            `${input.origin}/`,
          ).toString(),
          expiresAt: issued.expiresAt,
          timezone: match.timezone,
        },
        {
          provider: options.provider,
          signal: notificationProviderSignal(),
          // Handoffs expire in ten minutes; a queued retry would carry a dead link.
          retryPolicy: "disabled",
        },
      );
      const queued =
        delivery.status === "failed" && "retryQueued" in delivery && delivery.retryQueued === true;
      // A send that did not go takes back the handoff it just minted; nobody else holds it.
      if (delivery.status !== "sent" && !queued) {
        await revokeBookingCapabilities(tx, {
          shopId: input.shopId,
          bookingId: match.bookingId,
          purpose: "handoff",
          now,
        });
      }
      if (delivery.status === "sent") return "sent" as const;
      return queued ? ("queued" as const) : ("failed" as const);
    },
  );
  return result ?? "skipped";
}
