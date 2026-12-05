import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { getBookingForTrip } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import { codeForConfirmation } from "@/db/training/course-codes";
import { getTripWithBooked } from "@/db/trips/trips";
import {
  issueWaiverOnJoin,
  type JoinSignStep,
  openJoinSignStep,
  settleJoinWaiverDelivery,
} from "@/db/waivers/waiver-issue";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import type { DiverLocale } from "@/i18n/settings";
import { readinessLinkPath, readinessWaiverLinkPath } from "@/lib/bookings/booking-capabilities";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import {
  type Notification,
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { confirmationExtras } from "@/lib/messages/notifications/confirmation-extras";
import { log } from "@/lib/platform/log";
import { packsLogbook } from "@/lib/sites/diver-planning";
import { readLearningMaterials } from "@/lib/training/courses";

function emailUrl(path: string): string | undefined {
  const origin = publicAppUrl();
  return origin ? new URL(path, `${origin}/`).toString() : undefined;
}

/**
 * Send the just-booked party's confirmation and any releases safely. The
 * lead's own release rides in the confirmation as the thread's Sign step, on
 * the readiness link it carries (issue #2743); every other seat's goes to
 * the address the lead typed for that member as that seat's own thread link,
 * except a seat declared Under 18, whose address is sent nothing (issue #4003).
 */
export async function sendJoinMail(
  db: AppDb,
  input: {
    shop: NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
    trip: Awaited<ReturnType<typeof getTripWithBooked>>;
    lead: Awaited<ReturnType<typeof getBookingForTrip>>;
    primaryBookingId: string;
    /** The lead's release, opened before the response so her page can show it (`bookSpot`). */
    leadSignStep?: JoinSignStep | null;
    bookings: readonly { bookingId: string; personId: string }[];
    ownLocale: DiverLocale | null;
    money: {
      chargesOnline: boolean;
      partyTypes: readonly ParticipantType[];
    };
  },
): Promise<void> {
  const { shop, trip, lead, primaryBookingId, bookings, ownLocale } = input;
  const { chargesOnline, partyTypes } = input.money;
  const leadPersonId =
    lead?.person.id ?? bookings.find((seat) => seat.bookingId === primaryBookingId)?.personId;
  let leadWaiver: JoinSignStep | null = input.leadSignStep ?? null;
  let confirmationSent = false;
  if (lead?.person.email && trip && leadPersonId) {
    try {
      const fenced = await withErasureCoordinatedBookingSend(
        db,
        {
          shopId: shop.id,
          bookingId: primaryBookingId,
          expectedPersonId: leadPersonId,
          expectedTripId: trip.id,
          expectedEmail: lead.person.email,
        },
        async (tx) => {
          const freshLead = await getBookingForTrip(tx, shop.id, trip.id, primaryBookingId);
          const freshTrip = await getTripWithBooked(tx, shop.id, trip.id);
          if (!freshLead?.person.email || !freshTrip) return null;
          const readiness = await issueBookingCapability(tx, {
            shopId: shop.id,
            bookingId: primaryBookingId,
            purpose: "readiness",
            expectedPersonId: leadPersonId,
            expectedTripId: trip.id,
            delivered: true,
          });
          if (publicAppUrl() && !readiness) return null;
          // No readiness link, no Sign step: it is that link's own page.
          const waiver = readiness
            ? (input.leadSignStep ?? (await openJoinSignStep(tx, shop.id, primaryBookingId)))
            : null;
          // The eLearning code goes out with the confirmation (ADR
          // 20261120-course-elearning-codes): the lead's seat, once.
          const elearningCode = freshTrip.course
            ? await codeForConfirmation(tx, {
                shopId: shop.id,
                bookingId: primaryBookingId,
                sellsElearning: (freshTrip.course.eLearningPriceCents ?? 0) > 0,
              })
            : null;
          const delivery = await sendAndRecordNotification(
            tx,
            bookSpotConfirmation({
              elearningCode,
              shop,
              trip: freshTrip,
              confirmed: freshLead,
              to: freshLead.person.email,
              locale: recipientLocale(ownLocale ?? freshLead.person.locale, shop.defaultLocale),
              readinessUrl: readiness ? emailUrl(readinessLinkPath(readiness.token)) : undefined,
              waiverUrl:
                readiness && waiver
                  ? emailUrl(readinessWaiverLinkPath(readiness.token))
                  : undefined,
              chargesOnline,
              otherSeatTypes: partyTypes.slice(1),
            }),
            { signal: notificationProviderSignal() },
          );
          if (waiver && delivery.status === "sent") {
            await settleJoinWaiverDelivery(tx, {
              shopId: shop.id,
              bookingId: primaryBookingId,
              step: waiver,
              confirmationSent: true,
              confirmationProviderMessageId: delivery.providerMessageId,
            });
          }
          return { waiver, delivery };
        },
      );
      if (fenced) {
        leadWaiver = fenced.waiver ?? leadWaiver;
        confirmationSent = fenced.delivery.status === "sent";
      }
      if (fenced?.delivery.status === "failed") {
        log("booking.confirmation_send_failed", "error", { bookingId: primaryBookingId });
      }
    } catch (error) {
      // Email must never turn a completed, capacity-safe booking into an error page.
      log("booking.waiver_link_failed", "error", {
        bookingId: primaryBookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      log("booking.confirmation_prepare_failed", "error", {
        bookingId: primaryBookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }

  await Promise.all(
    bookings.map(async ({ bookingId, personId }) => {
      try {
        if (bookingId === primaryBookingId && leadWaiver) {
          if (!confirmationSent)
            await settleJoinWaiverDelivery(db, {
              shopId: shop.id,
              bookingId,
              step: leadWaiver,
              confirmationSent: false,
            });
          return;
        }
        // The lead's own seat, when its confirmation could not carry the Sign
        // step, gets its thread link at the lead's own address. Every other
        // seat gets its own thread link at the address the lead typed, unless
        // it was declared Under 18 (issue #4003).
        await issueWaiverOnJoin(db, shop.id, bookingId, {
          expectedPersonId: personId,
          expectedTripId: trip?.id,
        });
      } catch (error) {
        log("booking.waiver_on_join_failed", "error", {
          bookingId,
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
      }
    }),
  );
}

function bookSpotConfirmation(input: {
  shop: NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
  trip: NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;
  confirmed: NonNullable<Awaited<ReturnType<typeof getBookingForTrip>>>;
  to: string;
  locale: DiverLocale;
  readinessUrl: string | undefined;
  /** The thread's Sign step on that same readiness link, when the lead owes a release. */
  waiverUrl: string | undefined;
  chargesOnline: boolean;
  otherSeatTypes: readonly ParticipantType[];
  /** The code the shop handed this seat, when the course has one to give. */
  elearningCode: string | null;
}): Notification {
  const { shop, trip, confirmed } = input;
  return {
    kind: "booking_confirmation",
    bookingId: confirmed.booking.id,
    shopId: shop.id,
    to: input.to,
    locale: input.locale,
    diverName: confirmed.person.fullName,
    shopName: shop.name,
    tripTitle: trip.title,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    timezone: shop.timezone,
    dockCallMinutes: shop.dockCallMinutes,
    ...(trip.course != null ? { courseSession: true } : {}),
    readinessUrl: input.readinessUrl,
    waiverUrl: input.waiverUrl,
    packingList: shop.packingList,
    packingLogbook: packsLogbook({
      shopSuggests: shop.packingLogbook,
      courseSession: trip.course != null,
      holdsCertification: false,
    }),
    learningMaterials: trip.course
      ? readLearningMaterials(trip.course.learningMaterials)
      : undefined,
    ...(input.elearningCode ? { elearningCode: input.elearningCode } : {}),
    ...confirmationExtras({
      shop,
      trip,
      course: trip.course ?? null,
      participantType: confirmed.booking.participantType,
      partyTypes: input.otherSeatTypes,
      chargesOnline: input.chargesOnline,
      origin: publicAppUrl(),
    }),
  };
}
