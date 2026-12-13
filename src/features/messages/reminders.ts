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
  /**
   * Reminders that *were* due and were not sent, because the shop's civil hours
   * say so (`src/lib/messages/send-window.ts`). Counted apart from `skipped` because the
   * two mean opposite things to whoever reads the log line: `skipped` is "there
   * was nothing to send", `held` is "there was, and it is waiting for morning".
   */
  held: number;
  /**
   * Reminders that were due on a seat staff have not yet matched to a diver
   * (`identity_unconfirmed_at`). The address on the matched record may
   * be somebody else's, so nothing goes until staff confirm who it is; no
   * delivery row is written, so the cadence re-arms when they do.
   */
  identityHeld: number;
  /**
   * Reminders that were due, were sendable, and were not sent because the diver
   * had nothing left undone (`reminderEarnsItsSend`). A third
   * meaning again: `skipped` is "no cadence was due", `held` is "one was and it
   * is waiting for the shop's morning", and this is "one was, and no message
   * earned its send". Nothing is recorded for these — a falsified delivery row
   * would stop the nudge re-arming when a fact changes later in the same week.
   */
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
  /** Injectable clock; defaults to now. */
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  /**
   * Per-shop WhatsApp senders, keyed by shop id; defaults to whatever the
   * scanned shops have connected. A shop present here gets the courtesy text on
   * WhatsApp instead of SMS (docs ADR 20260802-whatsapp-cloud-api-per-shop).
   */
  whatsAppProviders?: Map<string, CourtesyProvider>;
  /** Origin for readiness links; defaults to the configured public app URL. */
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

/** A pass that has scanned `scanned` bookings and sent nothing yet. */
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
  kind: ReminderKind,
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
  if (kind !== "trip_reminder_24h") return {};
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

/**
 * Send every pre-trip reminder that has come due since the last run, across all
 * shops. Idempotent by construction: a booking's reminder is deduped by a
 * `notification_deliveries` row keyed on (booking, cadence kind), so re-running
 * only sends cadences not yet delivered (`src/lib/messages/reminders.ts`). Email is the
 * tracked channel when the diver has one; a phone-only diver is tracked from
 * the courtesy-text result instead. When email is the tracked channel, a
 * textable phone also gets a courtesy text on success — the reminder's dedup row
 * then suppresses both channels next run.
 *
 * That courtesy text goes out over the shop's own WhatsApp when it has connected
 * one, and over platform SMS otherwise — one message either way, never both
 * (`src/lib/messages/notifications/courtesy.ts`).
 *
 * **Due is not the same as worth sending**. Every due cadence is
 * put to `reminderEarnsItsSend` against the diver's own checklist: the 24-hour
 * dock reminder always passes, and the 7-day nudge is held back when the diver
 * has nothing left to do, counted as `settled`. That suppression writes no
 * delivery row, so it re-arms if a card lapses later in the same week.
 *
 * There is no timer in the app: a cron caller drives `now`
 * (docs ADR 20260721-scheduled-reminder-cadence). Fully degradable — with no
 * email or SMS provider configured every send records `not_configured` and the
 * staff notification dashboard surfaces it, exactly like every other channel.
 */
export async function sendDueReminders(
  db: AppDb,
  options: SendDueRemindersOptions = {},
): Promise<ReminderRunSummary> {
  const { now, emailProvider } = await reminderClockAndCorrections(db, options);
  const smsProvider = options.smsProvider ?? smsProviderFromEnvironment();
  const origin = options.appOrigin === undefined ? publicAppUrl() : options.appOrigin;
  // Whether a diver replying to this mail reaches DiveDay at all. The
  // `Reply-To` is a routable per-shop address only when a receiving domain is
  // configured (ADR 20260907-two-way-inbox decision 3); without one, replies
  // go to the shop's front desk and a line offering `C` would be a promise the
  // app cannot keep.
  const inboundEmailOn = Boolean(inboundEmailDomain());
  const horizon = new Date(now.getTime() + MAX_REMINDER_LEAD_HOURS * HOUR_MS);

  const rows = await db
    .select({
      booking: bookings,
      person: bookingRecipient(peopleWithRemoved),
      trip: tripsWithDeleted,
      shop: shops,
      // A course session's learning materials (ADR
      // 20261008-course-learning-materials); null on a fun dive. Joined on the
      // shop as well as the id, so a course row can only ever be this trip's
      // own shop's.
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
        // Only a seat the diver still holds: a released one (turned away at
        // the desk) is not a "see you tomorrow" (layer 3 review, dde-1 F2).
        seatHeld,
        isNull(peopleWithRemoved.anonymizedAt),
        and(eq(tripsWithDeleted.status, "scheduled"), notRehearsal(tripsWithDeleted)),
        gt(tripsWithDeleted.startsAt, now),
        lte(tripsWithDeleted.startsAt, horizon),
      ),
    );

  const summary = emptyReminderSummary(rows.length);
  if (rows.length === 0) return summary;

  // Resolved once for every shop in this scan rather than per booking — the
  // cron sweeps all shops at once, so a per-booking lookup would be an N+1
  // against a table that fits in a single query.
  const whatsAppProviders =
    options.whatsAppProviders ??
    (await whatsAppProvidersForShops(
      db,
      rows.map((row) => row.shop.id),
    ));

  // Which reminder cadences have already landed for these bookings.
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
    // **A held seat waits for staff**. Until someone confirms the
    // booker is the diver record the seat was matched to, the address on that
    // record may be somebody else's, and a reminder would hand them this
    // seat's link. The cadence re-arms the moment the hold clears, because no
    // delivery row is written for it. Staff are told on the roster's held-seat
    // row and Today's identity row ("Reminders wait…"), so the
    // desk can confirm ahead of the day.
    if (row.booking.identityUnconfirmedAt) {
      summary.identityHeld += 1;
      continue;
    }
    // **Due is not the same as sendable.** A fixed 14:00 UTC batch reached
    // Singapore at 22:00, Sydney at midnight and Fiji at 03:00 — every day, to
    // every diver sailing tomorrow. Held, not dropped: this pass
    // runs hourly and a cadence bucket is hours wide (the 24-hour reminder is
    // due from T-24h right up to departure, and any 24-hour span contains a
    // whole daytime window), so skipping the quiet passes cannot close it.
    if (!shopClock(row.shop, now).maySend(cadence.kind)) {
      summary.held += 1;
      continue;
    }
    dueRows.push({ row, cadence });
  }

  // One batched readiness pass per shop, the same call Today and check-in
  // make — not a full-roster recompute per booking. The night before a full
  // boat every seat on it comes due at once, and the per-booking detail read
  // re-derives the whole trip's readiness (~a dozen queries) each time.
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

  // A course's learning materials ride the week-out nudge to its students
  // until marked done. A course student's diver is the one it is for: a
  // snorkeler or a rider on the session is a passenger, sent neither the
  // course's words nor its materials. The "done" read is one
  // query per departure, not per student.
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

  // First which reminders send, then every link they carry, then the sends.
  const sending: Array<(typeof dueRows)[number] & ReminderContent> = [];
  for (const {
    row,
    row: { booking, shop },
    cadence,
  } of dueRows) {
    // The diver's own checklist, from their readiness page's engine, built
    // first: the rhythm rule decides on it whether this sends.
    const evidence = readinessByBooking.get(booking.id);
    const checklist = evidence ? checklistFor(evidence, booking.participantType) : null;
    // A course student's learning materials ride the week-out nudge until a
    // staffer marks them done (ADR 20261008-course-learning-materials). They
    // are a to-do of their own, so they also keep that nudge from being
    // suppressed as settled; the night-before brief never repeats them.
    // "Done" is the person's, across every departure of the course
    // (`courseMaterialsDoneByPerson`), so a tick on the pool weekend quiets
    // the open-water weekend's nudge too.
    const materialsDue = materialsByBooking.get(booking.id) ?? [];

    // **Due, sendable, and still not worth sending.** The 7-day nudge carries
    // the diver's to-do list and nothing else, so with nothing on it there is
    // no message to send. Checked *before* the links are minted below, so a
    // suppressed reminder does not mint a readiness token nobody will open, and
    // before the no-reachable-channel branch, so a settled diver with no email
    // and no phone is counted settled rather than failed. Nothing is written:
    // the un-sent cadence is what re-arms the nudge if a card lapses later in
    // the same week-wide bucket.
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
    // No request to negotiate `Accept-Language` from at a cron fire: this reads
    // what the diver's past requests recorded, else the shop's stored locale,
    // as the calendar feed does (ADR 20260731-per-person-notification-locale).
    // Email and SMS take this one value, so the channels never differ in language.
    const locale = recipientLocale(person.locale, shop.defaultLocale);
    const readinessUrl = links.urlFor(booking.id);
    const phone = smsRecipient(person.phone);
    // Where to go, on both leads and both channels.
    const meetingPoint = meetingPointForMessage(meetingPointOfRows(shop, trip));

    // Name the diver's own outstanding items from that same checklist, so the
    // reminder never diverges from the readiness engine — and so the rule above
    // and the words below cannot be reading two different answers.
    const { outstanding, medicalReview } = checklist
      ? reminderReadiness(checklist)
      : { outstanding: [], medicalReview: false };

    // The night-before (day) lead becomes the full brief: plain-language
    // conditions from the crew, what to bring, who to text, and a softer voice
    // for a first-timer. The 7-day nudge carries none of it.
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
          // Written in the shop's own units, so the brief agrees with the trip
          // page the diver opens from it (src/lib/sites/temperature-units.ts,
          // src/lib/sites/depth-units.ts). Storage stays Celsius and metres.
          { temperature: temperatureUnitFor(shop), depth: shop.depthUnit },
        )
      : null;
    const whoToText = isDay ? shop.contactPhone?.trim() || null : null;

    // Both bodies travel together: `sendCourtesyMessage` picks one and may fall
    // back to SMS after a failed WhatsApp send (ADR 20260909-reply-keywords).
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
          kind: cadence.kind,
          bookingId: booking.id,
          shopId: shop.id,
          to: person.email,
          locale,
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          timezone: shop.timezone,
          // What the sentence says is left: the checklist and
          // unfinished course materials; the medical review has its own sentence. The thread lists them.
          open: outstanding.length + (materialsDue.length > 0 ? 1 : 0),
          dockCallMinutes: shop.dockCallMinutes,
          ...(medicalReview ? { medicalReview: true } : {}),
          readinessUrl,
          ...(inboundEmailOn ? { replyKeywords: true } : {}),
          ...(student ? { courseSession: true } : {}),
          ...(await nightBeforeFlySafe(db, cadence.kind, { booking, person, trip, shop })),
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
      // No reachable channel — record it so staff can see the gap.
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
