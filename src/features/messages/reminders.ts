import { and, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import { listTripsReadiness } from "@/db/boarding/readiness";
import { bookingRecipient } from "@/db/bookings/booking-address";
import type { AppDb } from "@/db/client";
import { notificationProviderForDb, recordNotificationDelivery } from "@/db/messages/notifications";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { retryOwedFlySafeCorrections } from "@/db/safety/fly-safe-correction";
import { readReminderFlySafeHours } from "@/db/safety/fly-safe-plan";
import type { TripRequirement } from "@/db/schema/index";
import {
  bookings,
  courses,
  includingDeleted,
  includingRemoved,
  notificationDeliveries,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { notRehearsal, seatHeld } from "@/db/trips/trips";
import { shopClock } from "@/features/day/shop-clock";
import type { ReminderLinks } from "@/features/messages/reminder-links";
import { payableBalanceCents } from "@/features/money/payable-balance";
import { courseMaterialsDoneByPerson } from "@/features/training/course-materials";
import type { ReadinessResult } from "@/lib/boarding/readiness";
import { buildDiverChecklist, reminderReadiness } from "@/lib/boarding/readiness-summary";
import { isDiver, type ParticipantType } from "@/lib/bookings/participant-types";
import {
  type CourtesyProvider,
  inboundEmailDomain,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
  reminderForecast,
  reminderTexts,
  type SmsProvider,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";
import {
  dueReminder,
  MAX_REMINDER_LEAD_HOURS,
  type ReminderKind,
  reminderEarnsItsSend,
  TRIP_REMINDER_CADENCES,
} from "@/lib/messages/reminders";
import { temperatureUnitFor } from "@/lib/sites/temperature-units";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { readLearningMaterials } from "@/lib/training/courses";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";
import {
  deliverReminderChannels,
  type EmailReminderWork,
  mintReminderLinks,
  type SmsReminderWork,
} from "./reminder-delivery";

const REMINDER_KINDS: ReminderKind[] = TRIP_REMINDER_CADENCES.map((c) => c.kind);

export type ReminderRunSummary = {
  /** Active bookings on trips inside the reminder horizon. */
  scanned: number;
  /** Reminders whose tracked channel reported a real send. */
  sent: number;
  /** Bookings with no cadence due this run. */
  skipped: number;
  /** Due but waiting for the shop's civil hours; `skipped` means nothing was due. */
  held: number;
  /** Due on a seat staff have not matched to a diver; no row is written, so it re-arms. */
  identityHeld: number;
  /** The diver had nothing left undone. No row is written, so the nudge can re-arm. */
  settled: number;
  /** Reminders whose tracked channel failed or was not configured. */
  failed: number;
};

/** What a reminder that earns its send carries, decided before its link is minted. */
type ReminderContent = {
  checklist: ReturnType<typeof buildDiverChecklist> | null;
  materialsDue: ReturnType<typeof readLearningMaterials>;
};

export type SendDueRemindersOptions = {
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  /** Keyed by shop id; defaults to what the scanned shops have connected. */
  whatsAppProviders?: Map<string, CourtesyProvider>;
  appOrigin?: string | null;
};

function remindersWithIssuedLinks<T extends { row: { booking: { id: string } } }>(
  rows: T[],
  links: ReminderLinks,
  summary: { skipped: number },
): T[] {
  const sendable = rows.filter(({ row }) => links.shouldSend(row.booking.id));
  summary.skipped += rows.length - sendable.length;
  return sendable;
}

function emptyReminderSummary(scanned: number): ReminderRunSummary {
  return { scanned, sent: 0, skipped: 0, held: 0, identityHeld: 0, settled: 0, failed: 0 };
}

/** The diver's checklist for one seat: its kind and whether the shop states it free shape what it owes. */
function checklistFor(
  evidence: {
    requirement: TripRequirement | null;
    readiness: ReadinessResult;
    statedFree: boolean;
    trainingNoCardAsked: boolean;
  },
  participantType: ParticipantType,
) {
  return buildDiverChecklist(evidence.requirement, evidence.readiness, {
    participantType,
    statedFree: evidence.statedFree,
    trainingNoCardAsked: evidence.trainingNoCardAsked,
  });
}

/**
 * The night before a diver's last boat with the shop, the email says the
 * fly-safe rule in hours under the dock time (H-20261022-reminder-fly-safe-in); every other reminder,
 * and a seat the plan is silent on, carries nothing.
 */
async function nightBeforeFlySafe(
  db: AppDb,
  seat: {
    booking: { participantType: ParticipantType };
    person: { id: string };
    trip: { id: string; startsAt: Date };
    shop: { id: string; timezone: string };
  },
): Promise<{
  flySafeHours?: number;
  tripId?: string;
  personId?: string;
  flySafeExposureId?: string;
}> {
  const flySafeHours = await readReminderFlySafeHours(db, {
    shop: { id: seat.shop.id },
    person: { id: seat.person.id },
    participantType: seat.booking.participantType,
    detail: { shop: { timezone: seat.shop.timezone }, trip: seat.trip },
  });
  return flySafeHours === null
    ? {}
    : {
        flySafeHours,
        tripId: seat.trip.id,
        personId: seat.person.id,
        flySafeExposureId: crypto.randomUUID(),
      };
}

/**
 * `reminderEarnsItsSend` for one seat, with the shop's week-out switch: off, it
 * silences only the plain hello, never a to-do or materials due (ADR
 * 20261005-optional-shop-features).
 */
function seatEarnsItsSend(
  kind: ReminderKind,
  checklist: Parameters<typeof reminderEarnsItsSend>[1],
  courseMaterialsDue: boolean,
  shop: { weekOutReminderEnabled: boolean },
): boolean {
  return reminderEarnsItsSend(kind, checklist, {
    courseMaterialsDue,
    weekOutHello: shop.weekOutReminderEnabled,
  });
}

async function reminderClockAndCorrections(db: AppDb, options: SendDueRemindersOptions) {
  const now = options.now ?? nowDate();
  const emailProvider = notificationProviderForDb(options.emailProvider);
  await retryOwedFlySafeCorrections(db, { now, emailProvider });
  return { now, emailProvider };
}

async function balanceToPay(
  db: AppDb,
  shop: Pick<typeof shops.$inferSelect, "id" | "currency">,
  booking: Parameters<typeof payableBalanceCents>[2],
  email: string,
) {
  const cents = await payableBalanceCents(db, shop.id, booking, email);
  return cents === null ? {} : { balance: { cents, currency: shop.currency } };
}

/**
 * Idempotent: one `notification_deliveries` row per (booking, cadence kind)
 * suppresses both channels next run (ADR 20260721-scheduled-reminder-cadence).
 */
export async function sendDueReminders(
  db: AppDb,
  options: SendDueRemindersOptions = {},
): Promise<ReminderRunSummary> {
  const { now, emailProvider } = await reminderClockAndCorrections(db, options);
  const smsProvider = options.smsProvider ?? smsProviderFromEnvironment();
  const origin = options.appOrigin === undefined ? publicAppUrl() : options.appOrigin;
  // Without a receiving domain, replies go to the shop's front desk, so a line
  // offering `C` would be a promise the app cannot keep.
  const inboundEmailOn = Boolean(inboundEmailDomain());
  const horizon = new Date(now.getTime() + MAX_REMINDER_LEAD_HOURS * HOUR_MS);

  const rows = await db
    .select({
      booking: bookings,
      person: bookingRecipient(peopleWithRemoved),
      trip: tripsWithDeleted,
      shop: shops,
      // Joined on the shop as well as the id, so it can only be this shop's course.
      courseMaterials: courses.learningMaterials,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(
      courses,
      and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, tripsWithDeleted.shopId)),
    )
    .where(
      and(
        // A released seat (turned away at the desk) is not a "see you tomorrow".
        seatHeld,
        isNull(peopleWithRemoved.anonymizedAt),
        and(eq(tripsWithDeleted.status, "scheduled"), notRehearsal(tripsWithDeleted)),
        gt(tripsWithDeleted.startsAt, now),
        lte(tripsWithDeleted.startsAt, horizon),
      ),
    );

  const summary = emptyReminderSummary(rows.length);
  if (rows.length === 0) return summary;

  const whatsAppProviders =
    options.whatsAppProviders ??
    (await whatsAppProvidersForShops(
      db,
      rows.map((row) => row.shop.id),
    ));

  const bookingIds = rows.map((r) => r.booking.id);
  const delivered = await db
    .select({ bookingId: notificationDeliveries.bookingId, kind: notificationDeliveries.kind })
    .from(notificationDeliveries)
    .where(
      and(
        inArray(notificationDeliveries.bookingId, bookingIds),
        inArray(notificationDeliveries.kind, REMINDER_KINDS),
        eq(notificationDeliveries.status, "sent"),
        isNull(notificationDeliveries.supersededAt),
      ),
    );
  const sentByBooking = new Map<string, Set<string>>();
  for (const row of delivered) {
    const set = sentByBooking.get(row.bookingId) ?? new Set<string>();
    set.add(row.kind);
    sentByBooking.set(row.bookingId, set);
  }

  const emailWork: EmailReminderWork[] = [];
  const smsWork: SmsReminderWork[] = [];

  // Which cadence, if any, each booking is due for — decided up front so the
  // readiness batch below only covers trips with something to send.
  const dueRows: Array<{
    row: (typeof rows)[number];
    cadence: NonNullable<ReturnType<typeof dueReminder>>;
  }> = [];
  for (const row of rows) {
    const cadence = dueReminder({
      startsAt: row.trip.startsAt,
      now,
      sentKinds: sentByBooking.get(row.booking.id) ?? new Set(),
      bookedAt: row.booking.createdAt,
    });
    if (!cadence) {
      summary.skipped += 1;
      continue;
    }
    // A held seat's address may be somebody else's, and a reminder would hand
    // them this seat's link. No row is written, so it re-arms when the hold clears.
    if (row.booking.identityUnconfirmedAt) {
      summary.identityHeld += 1;
      continue;
    }
    // Held, not dropped: a cadence bucket is hours wide, so an hourly pass
    // inside the shop's hours still reaches it.
    if (!shopClock(row.shop, now).maySend(cadence.kind)) {
      summary.held += 1;
      continue;
    }
    dueRows.push({ row, cadence });
  }

  // One batched readiness pass per shop: the per-booking read re-derives the
  // whole trip's readiness each time.
  const dueTripsByShop = new Map<string, Set<string>>();
  for (const { row } of dueRows) {
    const set = dueTripsByShop.get(row.shop.id) ?? new Set<string>();
    set.add(row.trip.id);
    dueTripsByShop.set(row.shop.id, set);
  }
  const readinessByBooking = new Map<
    string,
    Awaited<ReturnType<typeof listTripsReadiness>>[number]
  >();
  await Promise.all(
    [...dueTripsByShop].map(async ([shopId, tripIds]) => {
      for (const row of await listTripsReadiness(db, shopId, [...tripIds], now)) {
        readinessByBooking.set(row.booking.id, row);
      }
    }),
  );

  // A snorkeler or rider on a course session is a passenger, sent neither the
  // course's words nor its materials.
  const materialsByBooking = new Map<string, ReturnType<typeof readLearningMaterials>>();
  const materialSeats = new Map<
    string,
    {
      shopId: string;
      courseId: string;
      around: Date;
      seats: Array<{
        bookingId: string;
        personId: string;
        list: ReturnType<typeof readLearningMaterials>;
      }>;
    }
  >();
  for (const {
    row: { booking, person, trip, shop, courseMaterials },
    cadence,
  } of dueRows) {
    if (cadence.kind !== "trip_reminder_7d" || !trip.courseId) continue;
    if (!isDiver(booking.participantType) || booking.courseMaterialsDoneAt) continue;
    const list = readLearningMaterials(courseMaterials);
    if (list.length === 0) continue;
    const key = `${shop.id}|${trip.courseId}|${trip.startsAt.getTime()}`;
    const group = materialSeats.get(key) ?? {
      shopId: shop.id,
      courseId: trip.courseId,
      around: trip.startsAt,
      seats: [],
    };
    group.seats.push({ bookingId: booking.id, personId: person.id, list });
    materialSeats.set(key, group);
  }
  await Promise.all(
    [...materialSeats.values()].map(async (group) => {
      const done = await courseMaterialsDoneByPerson(db, {
        shopId: group.shopId,
        courseId: group.courseId,
        personIds: group.seats.map((seat) => seat.personId),
        around: group.around,
      });
      for (const seat of group.seats) {
        if (!done.has(seat.personId)) materialsByBooking.set(seat.bookingId, seat.list);
      }
    }),
  );

  const sending: Array<(typeof dueRows)[number] & ReminderContent> = [];
  for (const {
    row,
    row: { booking, shop },
    cadence,
  } of dueRows) {
    const evidence = readinessByBooking.get(booking.id);
    const checklist = evidence ? checklistFor(evidence, booking.participantType) : null;
    // A to-do of their own, so they keep the week-out nudge from settling.
    // "Done" is the person's, across every departure of the course.
    const materialsDue = materialsByBooking.get(booking.id) ?? [];

    // Before minting links and before the no-channel branch, so a settled
    // diver mints no token and is not counted failed.
    if (!seatEarnsItsSend(cadence.kind, checklist, materialsDue.length > 0, shop)) {
      summary.settled += 1;
      continue;
    }
    sending.push({ row, cadence, checklist, materialsDue });
  }

  const links = await mintReminderLinks(db, origin, sending, now, whatsAppProviders);
  const sendable = remindersWithIssuedLinks(sending, links, summary);
  for (const {
    row: { booking, person, trip, shop },
    cadence,
    checklist,
    materialsDue,
  } of sendable) {
    const student = Boolean(trip.courseId) && isDiver(booking.participantType);
    const lead = cadence.kind === "trip_reminder_7d" ? "week" : "day";
    // ADR 20260731-per-person-notification-locale
    const locale = recipientLocale(person.locale, shop.defaultLocale);
    const readinessUrl = links.urlFor(booking.id);
    const phone = smsRecipient(person.phone);
    const meetingPoint = meetingPointForMessage(meetingPointOfRows(shop, trip));

    const { outstanding, medicalReview } = checklist
      ? reminderReadiness(checklist)
      : { outstanding: [], medicalReview: false };

    const isDay = cadence.kind === "trip_reminder_24h";
    const forecast = isDay
      ? reminderForecast(
          locale,
          {
            conditionsSummary: trip.conditionsSummary,
            waterTemperatureC: trip.waterTemperatureC,
            visibilityMeters: trip.visibilityMeters,
            surfaceConditions: trip.surfaceConditions,
          },
          { temperature: temperatureUnitFor(shop), depth: shop.depthUnit },
        )
      : null;
    const whoToText = isDay ? shop.contactPhone?.trim() || null : null;

    // Both bodies: `sendCourtesyMessage` may fall back to SMS after WhatsApp fails.
    const { sms: smsBody, whatsApp: whatsAppBody } = reminderTexts(locale, {
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      timezone: shop.timezone,
      lead,
      dockCallMinutes: shop.dockCallMinutes,
      outstanding,
      medicalReview,
      forecast,
      whoToText,
      materials: materialsDue,
      courseSession: student,
      diveMode: trip.diveMode,
      meetingPoint,
      readinessUrl,
    });

    if (person.email) {
      emailWork.push({
        bookingId: booking.id,
        personId: person.id,
        tripId: trip.id,
        email: person.email,
        shopId: shop.id,
        shopName: shop.name,
        kind: cadence.kind,
        phone,
        smsBody,
        locale,
        whatsAppBody,
        notification: {
          ...(isDay
            ? {
                kind: "trip_reminder_24h",
                diverName: person.fullName,
                outstanding,
                meetingPoint,
                ...(forecast ? { forecast } : {}),
                ...(await nightBeforeFlySafe(db, { booking, person, trip, shop })),
              }
            : {
                kind: "trip_reminder_7d",
                open: outstanding.length + (materialsDue.length > 0 ? 1 : 0),
                ...(await balanceToPay(db, shop, booking, person.email)),
              }),
          bookingId: booking.id,
          shopId: shop.id,
          to: person.email,
          locale,
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          timezone: shop.timezone,
          dockCallMinutes: shop.dockCallMinutes,
          ...(medicalReview ? { medicalReview: true } : {}),
          readinessUrl,
          ...(inboundEmailOn ? { replyKeywords: true } : {}),
          ...(student ? { courseSession: true } : {}),
        },
      });
    } else if (phone) {
      smsWork.push({
        bookingId: booking.id,
        personId: person.id,
        tripId: trip.id,
        email: person.email,
        shopId: shop.id,
        shopName: shop.name,
        kind: cadence.kind,
        phone,
        smsBody,
        locale,
        whatsAppBody,
      });
    } else {
      await recordNotificationDelivery(db, {
        shopId: shop.id,
        bookingId: booking.id,
        kind: cadence.kind,
        delivery: { status: "not_configured" },
      });
      summary.failed += 1;
    }
  }

  await deliverReminderChannels(db, {
    emailWork,
    smsWork,
    emailProvider,
    smsProvider,
    whatsAppProviders,
    now,
    links,
    summary,
  });

  return summary;
}
