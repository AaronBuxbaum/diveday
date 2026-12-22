import { and, eq, gt, ne } from "drizzle-orm";
import { withErasureCoordinatedPersonSend } from "@/db/boarding/erasure-coordinated-send";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  shops,
  trips,
  waiverRecords,
} from "@/db/schema/index";
import { seatHeld } from "@/db/trips/trips";
import { doctorPageOpen } from "@/db/waivers/waivers";
import { doctorFormLinkPath, seatAddressIsLeadTyped } from "@/lib/bookings/booking-capabilities";
import { isHeldToMedical } from "@/lib/bookings/participant-types";
import {
  type NotificationProvider,
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { isUnresolvedMedicalHold } from "@/lib/waivers/waivers";

export type SignedReleaseCopyOutcome =
  | { sent: true }
  | {
      sent: false;
      reason: "not_found" | "co_signed" | "not_signed" | "no_email" | "address_unproven";
    };

async function holdsUpcomingSeatHeldToMedical(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const upcoming = await db
    .select({ participantType: bookings.participantType })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
        seatHeld,
        ne(trips.status, "cancelled"),
        gt(trips.endsAt, nowDate()),
      ),
    );
  return upcoming.some((seat) => isHeldToMedical(seat.participantType));
}

export async function sendSignedReleaseCopy(
  db: AppDb,
  input: { shopId: string; recordId: string },
  options: { provider?: NotificationProvider; appOrigin?: string | null } = {},
): Promise<SignedReleaseCopyOutcome> {
  const [observed] = await db
    .select({ personId: waiverRecords.personId })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.id, input.recordId), eq(waiverRecords.shopId, input.shopId)))
    .limit(1);
  if (!observed) return { sent: false, reason: "not_found" };
  const outcome = await withErasureCoordinatedPersonSend(
    db,
    { shopId: input.shopId, personId: observed.personId },
    async (tx): Promise<SignedReleaseCopyOutcome> => {
      const [row] = await tx
        .select({
          record: waiverRecords,
          person: {
            fullName: peopleWithRemoved.fullName,
            email: peopleWithRemoved.email,
            locale: peopleWithRemoved.locale,
          },
          shop: { name: shops.name, timezone: shops.timezone, defaultLocale: shops.defaultLocale },
          seat: {
            identityUnconfirmedAt: bookings.identityUnconfirmedAt,
            contactTypedByLeadAt: bookings.contactTypedByLeadAt,
            claimedAt: bookings.claimedAt,
            participantType: bookings.participantType,
          },
        })
        .from(waiverRecords)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, waiverRecords.personId),
            eq(peopleWithRemoved.shopId, waiverRecords.shopId),
          ),
        )
        .innerJoin(shops, eq(shops.id, waiverRecords.shopId))
        .leftJoin(
          bookings,
          and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
        )
        .where(
          and(
            eq(waiverRecords.id, input.recordId),
            eq(waiverRecords.shopId, input.shopId),
            eq(waiverRecords.personId, observed.personId),
          ),
        )
        .limit(1);
      if (!row) return { sent: false, reason: "not_found" };
      const { record, person, shop, seat } = row;
      if (record.guardianSignedAt) return { sent: false, reason: "co_signed" };
      if (!record.signedAt) return { sent: false, reason: "not_signed" };
      if (!person.email) return { sent: false, reason: "no_email" };
      if (seat && (seat.identityUnconfirmedAt || seatAddressIsLeadTyped(seat)))
        return { sent: false, reason: "address_unproven" };

      const medicalReviewPending =
        isUnresolvedMedicalHold(record) &&
        (!seat ||
          isHeldToMedical(seat.participantType) ||
          (await holdsUpcomingSeatHeldToMedical(tx, input.shopId, record.personId)));
      const origin = options.appOrigin === undefined ? publicAppUrl() : options.appOrigin;
      const capability =
        medicalReviewPending && origin && record.bookingId && (await doctorPageOpen(tx, record))
          ? await issueBookingCapability(tx, {
              shopId: input.shopId,
              bookingId: record.bookingId,
              purpose: "readiness",
              expectedPersonId: record.personId,
              delivered: true,
            })
          : null;

      await sendAndRecordNotification(
        tx,
        {
          kind: "signed_release_copy",
          waiverRecordId: record.id,
          shopId: input.shopId,
          to: person.email,
          locale: recipientLocale(person.locale, shop.defaultLocale),
          diverName: person.fullName,
          shopName: shop.name,
          releaseTitle: record.templateTitle,
          releaseVersion: record.templateVersion,
          releaseBody: record.templateBody,
          signedAt: record.signedAt,
          timezone: shop.timezone,
          medicalReviewPending,
          ...(capability
            ? {
                doctorFormUrl: new URL(
                  doctorFormLinkPath(capability.token),
                  `${origin}/`,
                ).toString(),
              }
            : {}),
        },
        { provider: options.provider, signal: notificationProviderSignal() },
      );
      return { sent: true };
    },
  );
  return outcome ?? { sent: false, reason: "not_found" };
}
