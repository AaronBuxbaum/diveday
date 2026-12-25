import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  departureBoatSafety,
  departureBoatSafetyFor,
  departureBoatSafetySnapshot,
  rebindDepartureBoatSafetyTime,
  todayBoatSafety,
} from "@/db/safety/boat-safety";
import {
  correctFlySafeForBooking,
  correctFlySafeForPerson,
  correctFlySafeForTripChange,
  sendFlySafeCorrections,
} from "@/db/safety/fly-safe-correction";
import {
  acknowledgeFlySafeFollowUp,
  listFlySafeFollowUps,
  listShopFlySafeFollowUps,
} from "@/db/safety/fly-safe-follow-ups";
import { readPlannedFlySafe, readReminderFlySafeHours } from "@/db/safety/fly-safe-plan";
import { rearmFailedFlySafeCorrection } from "@/db/safety/fly-safe-queued";
import { rememberFlySafeTold } from "@/db/safety/fly-safe-told";
import {
  getIncidentReportPage,
  mayStartTripIncidentReport,
} from "@/db/safety/incident-report-reads";
import {
  addIncidentPerson,
  recordIncidentDraft,
  removeIncidentPerson,
} from "@/db/safety/incident-reports";
import {
  bookingsWithMedicalAlert,
  emergencyReadMedicalAlert,
  medicalAlertForSeat,
  medicalAlertPrefill,
  medicalAlertsForOfflineSave,
  medicalAlertsForTrip,
  readMedicalAlertsForPrint,
  recordMedicalAlertsPrint,
  recordMedicalAlertTrailLine,
} from "@/db/safety/medical-alerts";
import {
  markMissingSubjectFound,
  openMissingAlerts,
  raiseMissingDiverAlert,
  startMissingDiverReport,
} from "@/db/safety/missing-diver-report";
import {
  boats,
  bookings,
  departureBoatSafetySnapshots,
  incidentReportPeople,
  tripAssignments,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { insertBooking, insertPerson, insertTrip, insertWaiverRecord } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const HOUR_MS = 3_600_000;
const fromNow = (hours: number) => new Date(nowDate().getTime() + hours * HOUR_MS);

async function insertSeatedDiver(db: AppDb, a: ShopA, tripId: string) {
  const person = await insertPerson(db, a.shopId, { email: `${randomUUID()}@example.com` });
  const booking = await insertBooking(db, { shopId: a.shopId, tripId, personId: person.id });
  return { person, booking };
}

async function insertUnderwayTrip(db: AppDb, a: ShopA) {
  const trip = await insertTrip(db, a.shopId, { startsAt: fromNow(-1) });
  await db
    .insert(tripAssignments)
    .values({ shopId: a.shopId, tripId: trip.id, personId: a.staffId });
  return trip;
}

const boatScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId, { boatId: a.boatId });
    await db.update(boats).set({ coiExpiresOn: "2000-01-01" }).where(eq(boats.id, a.boatId));
    await db.insert(departureBoatSafetySnapshots).values({
      shopId: a.shopId,
      tripId: trip.id,
      boatId: a.boatId,
      boatName: "Swept boat",
      judgedOn: calendarDateInTimezone(trip.startsAt, a.shop.timezone),
      departureStartsAt: trip.startsAt,
      papers: {
        certifiedPassengers: 6,
        certifiedTotalPersons: 8,
        coiExpiresOn: null,
        inspectionDueOn: null,
        registrationExpiresOn: null,
        insuranceExpiresOn: null,
      },
      notices: [],
      capturedAt: a.now,
    });
    return trip;
  },
  ({ shopId }, trip, a) => {
    const aboard = {
      passengers: { booked: 20, boarded: 20 },
      crew: { assigned: 1, boarded: 1 },
    };
    const onDate = calendarDateInTimezone(trip.startsAt, a.shop.timezone);
    return [
      call(departureBoatSafety, shopId, { boatId: a.boatId, onDate, ...aboard }),
      call(todayBoatSafety, shopId, {
        todayLocal: onDate,
        departures: [{ tripId: trip.id, boatId: a.boatId }],
      }),
      call(departureBoatSafetyFor, shopId, {
        tripId: trip.id,
        boatId: a.boatId,
        startsAt: trip.startsAt,
        timeZone: a.shop.timezone,
        now: nowDate(),
        ...aboard,
      }),
      call(rebindDepartureBoatSafetyTime, {
        shopId,
        tripId: trip.id,
        before: { startsAt: trip.startsAt },
        after: { startsAt: fromNow(400) },
      }),
      call(departureBoatSafetySnapshot, shopId, trip.id),
    ];
  },
);

const flySafeScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId);
    const told = await insertSeatedDiver(db, a, trip.id);
    const failed = await insertSeatedDiver(db, a, trip.id);
    await db
      .update(bookings)
      .set({ flySafeHoursTold: 99, flySafeRecipientUnknown: true })
      .where(eq(bookings.id, told.booking.id));
    const correctionId = randomUUID();
    await db
      .update(bookings)
      .set({
        flySafeHoursTold: 99,
        flySafeCorrectedAt: a.now,
        flySafeCorrectionId: correctionId,
      })
      .where(eq(bookings.id, failed.booking.id));
    const followUps = await listShopFlySafeFollowUps(db, { shopId: a.shopId });
    const followUp = followUps.find((item) => item.bookingId === told.booking.id);
    if (!followUp) throw new Error("no fly-safe follow-up");
    return { trip, told, failed, correctionId, fingerprint: followUp.fingerprint };
  },
  ({ shopId, staffId }, { trip, told, failed, correctionId, fingerprint }, a) => {
    const seat = {
      personId: told.person.id,
      participantType: "diver" as const,
      trip: { id: trip.id, startsAt: trip.startsAt },
    };
    return [
      call(listFlySafeFollowUps, { shopId, tripId: trip.id }),
      call(listShopFlySafeFollowUps, { shopId }),
      call(acknowledgeFlySafeFollowUp, {
        shopId,
        bookingId: told.booking.id,
        actorPersonId: staffId,
        fingerprint,
      }),
      call(correctFlySafeForBooking, { shopId, bookingId: told.booking.id }),
      call(correctFlySafeForTripChange, { shopId, tripId: trip.id }),
      call(correctFlySafeForPerson, { shopId, personId: told.person.id }),
      call(sendFlySafeCorrections, { shopId, tripId: trip.id }),
      call(rearmFailedFlySafeCorrection, {
        shopId,
        bookingId: failed.booking.id,
        correctionId,
      }),
      call(rememberFlySafeTold, {
        shopId,
        bookingId: told.booking.id,
        notification: {
          kind: "trip_reminder_24h",
          bookingId: told.booking.id,
          shopId,
          to: "told@example.com",
          locale: "en-US",
          shopName: "Swept",
          tripTitle: "Swept",
          startsAt: trip.startsAt,
          timezone: a.shop.timezone,
          outstanding: [],
          flySafeHours: 18,
          tripId: trip.id,
          personId: told.person.id,
        },
        delivery: { status: "sent", providerMessageId: "swept" },
      }),
      call(readPlannedFlySafe, {
        shop: { id: shopId },
        person: { id: told.person.id },
        participantType: "diver",
        detail: { shop: { timezone: a.shop.timezone }, trip },
      }),
      call(readReminderFlySafeHours, { id: shopId, timezone: a.shop.timezone }, [seat]),
    ];
  },
);

const medicalScene = scene(
  async (db, a) => {
    const trip = await insertUnderwayTrip(db, a);
    const { person, booking } = await insertSeatedDiver(db, a, trip.id);
    const record = await insertWaiverRecord(db, {
      shopId: a.shopId,
      personId: person.id,
      templateId: a.templateId,
      bookingId: booking.id,
      status: "completed",
      consentedAt: nowDate(),
      signedAt: nowDate(),
      completedAt: nowDate(),
      signedName: "Swept Signer",
      signatureMethod: "typed",
      medicalAlert: "Swept inhaler",
    });
    return { trip, person, booking, record, alertId: randomUUID() };
  },
  ({ shopId, staffId }, { trip, person, booking, record, alertId }) => {
    const seat = { shopId, tripId: trip.id, bookingId: booking.id };
    return [
      call(medicalAlertsForTrip, shopId, trip.id),
      call(medicalAlertForSeat, seat),
      call(bookingsWithMedicalAlert, shopId, new Map([[booking.id, record.id]])),
      call(recordMedicalAlertTrailLine, {
        shopId,
        personId: person.id,
        actorPersonId: staffId,
        code: "medical_alert_read",
        departureId: trip.id,
      }),
      call(
        medicalAlertPrefill,
        { id: alertId, shopId, personId: person.id, bookingId: booking.id },
        null,
      ),
      call(medicalAlertsForOfflineSave, {
        shopId,
        tripId: trip.id,
        readerId: staffId,
        bookingIds: [booking.id],
      }),
      call(readMedicalAlertsForPrint, { shopId, tripId: trip.id, printerId: staffId }),
      call(recordMedicalAlertsPrint, {
        shopId,
        tripId: trip.id,
        printerId: staffId,
        read: {
          ok: true,
          printed: {
            texts: new Map([[booking.id, "Swept inhaler"]]),
            printedBy: "Swept",
            printedAt: nowDate(),
          },
          divers: [{ bookingId: booking.id, personId: person.id }],
        },
      }),
      call(emergencyReadMedicalAlert, { ...seat, readerId: staffId }),
    ];
  },
);

const incidentScene = scene(
  async (db, a) => {
    const trip = await insertUnderwayTrip(db, a);
    const { booking } = await insertSeatedDiver(db, a, trip.id);
    const witness = await insertSeatedDiver(db, a, trip.id);
    const bystander = await insertSeatedDiver(db, a, trip.id);
    await seedRollCallEvidence(db, {
      shopId: a.shopId,
      tripId: trip.id,
      bookingId: booking.id,
      recordedByPersonId: a.staffId,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      meetingDay: 0,
      occurredAt: nowDate(),
    });
    const subject = { kind: "diver" as const, bookingId: booking.id };
    const raised = await raiseMissingDiverAlert(db, {
      shopId: a.shopId,
      tripId: trip.id,
      subject,
      actorPersonId: a.staffId,
    });
    if (!raised.ok || !raised.reportId) throw new Error("no missing diver report");
    const [row] = await db
      .insert(incidentReportPeople)
      .values({
        shopId: a.shopId,
        reportId: raised.reportId,
        bookingId: witness.booking.id,
        involvement: "witness",
      })
      .returning({ id: incidentReportPeople.id });
    return {
      trip,
      subject,
      reportId: raised.reportId,
      rowId: row?.id ?? "",
      bystander: bystander.booking.id,
    };
  },
  ({ shopId, staffId }, { trip, subject, reportId, rowId, bystander }, a) => {
    const report = { shopId, tripId: trip.id, reportId, actorPersonId: staffId };
    const missing = { shopId, tripId: trip.id, subject, actorPersonId: staffId };
    return [
      call(startMissingDiverReport, missing),
      call(raiseMissingDiverAlert, missing),
      call(markMissingSubjectFound, missing),
      call(openMissingAlerts, shopId, trip.id),
      call(mayStartTripIncidentReport, { shopId, tripId: trip.id, personId: a.staffId }),
      call(getIncidentReportPage, { shopId, tripId: trip.id, reportId, personId: staffId }),
      call(recordIncidentDraft, {
        ...report,
        fields: {
          occurredAt: nowDate(),
          diveSiteId: null,
          locationText: "Swept reef",
          whatHappened: "Swept",
          kind: "missing_diver",
          severity: null,
          firstAidGiven: null,
          oxygenGiven: null,
          oxygenMinutes: null,
          emergencyServicesCalled: null,
          handoverKind: null,
          handoverDetail: null,
          handedOverAt: null,
          followUp: null,
        },
      }),
      call(addIncidentPerson, {
        ...report,
        subject: { kind: "booking", bookingId: bystander },
        involvement: "witness",
      }),
      call(removeIncidentPerson, { ...report, rowId }),
    ];
  },
);

export const SAFETY_SCENES: readonly Scene[] = [
  boatScene,
  flySafeScene,
  medicalScene,
  incidentScene,
];
