import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { vi } from "vitest";
import { departuresMayBeAtSea, heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import {
  lockBoardingCertificationEvidence,
  rewriteBoardingSnapshotReviewer,
} from "@/db/boarding/boarding-certification-snapshot";
import {
  dismissBoardingObservation,
  observationStanding,
  openBoardingObservationsByTrip,
} from "@/db/boarding/boarding-observations";
import { listTripBuddyTeamEvents, listTripBuddyTeams } from "@/db/boarding/buddy-team-reads";
import {
  addBuddyTeamMember,
  dissolveBuddyTeam,
  formBuddyTeam,
  formBuddyTeamInTx,
  removeBuddyTeamMember,
} from "@/db/boarding/buddy-teams";
import {
  withErasureCoordinatedBookingSend,
  withErasureCoordinatedPersonSend,
} from "@/db/boarding/erasure-coordinated-send";
import {
  manifestRevision,
  publishManifestEvent,
  publishManifestEventsForPerson,
} from "@/db/boarding/manifest-events";
import {
  listCountedAboardBlockedByTrip,
  listUnaccountedForByTrip,
} from "@/db/boarding/manifests/aboard-reads";
import { withheldOfflineRollCallNoteDisposition } from "@/db/boarding/manifests/roll-call-gates";
import { sendMissingDiverAllClear } from "@/db/boarding/missing-diver-alerts";
import {
  affectedSubjects,
  rollCallHasThemBack,
  subjectOnDeparture,
  subjectRollCallEvents,
} from "@/db/boarding/missing-subject";
import {
  liveCrewCaptureValid,
  offlineCrewFrontierValid,
} from "@/db/boarding/offline-crew-roll-call-capture";
import { reviewPersonIsCurrent } from "@/db/boarding/offline-review-identity";
import {
  lockReviewConfirmation,
  refuseReviewConfirmation,
} from "@/db/boarding/offline-review-refusals";
import { validateOfflineRollCallCapture } from "@/db/boarding/offline-roll-call-capture";
import { offlineFrontierMatches, standingFrontier } from "@/db/boarding/offline-roll-call-frontier";
import { spendOpenSightingsOfSeat } from "@/db/boarding/open-sightings";
import {
  createChecklistItem,
  deleteChecklistItem,
  recordPreDepartureCheck,
  reorderChecklistItems,
} from "@/db/boarding/pre-departure-check";
import { activeCertificationReviewerId } from "@/db/boarding/readiness/certifications";
import {
  getTripSiteRequirement,
  upsertTripRequirements,
} from "@/db/boarding/readiness/requirements";
import { courseCertifiesOnTrip } from "@/db/boarding/readiness/shop-issued";
import {
  causalMeetingDay,
  causalRetractionTarget,
  manifestRollCallReads,
  prepareCausalRollCall,
  refreshCausalRollCall,
} from "@/db/boarding/roll-call-causal-store";
import type { AppDb } from "@/db/client";
import {
  boardingObservations,
  bookings,
  incidentReportPeople,
  incidentReports,
  manifestRevisions,
  offlineReviewRefusals,
  pushSubscriptions,
  tripDives,
  tripScheduleDays,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { signOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import { signRollCallWitness } from "@/lib/boarding/offline-roll-call-witness";
import { nowDate } from "@/lib/time/clock";
import { insertBooking, insertCourse, insertDiveSite, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene, signedForCaller, takesNamedLock } from "../scene";

const HOUR_MS = 3_600_000;

type Mark = Partial<Parameters<typeof seedRollCallEvidence>[1]>;

export async function insertSeatMark(db: AppDb, a: ShopA, over: Mark = {}) {
  const clientEventId = randomUUID();
  await seedRollCallEvidence(db, {
    shopId: a.shopId,
    tripId: a.tripId,
    bookingId: a.bookingId,
    recordedByPersonId: a.staffId,
    status: "boarded",
    checkpoint: "after_dive_1",
    meetingDay: 0,
    clientEventId,
    occurredAt: a.now,
    ...over,
  });
  return clientEventId;
}

const sent = async () => "sent";

async function seatsOf(db: AppDb, a: ShopA) {
  const rows = await db
    .select({ id: bookings.id, personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.tripId, a.tripId));
  const lead = rows.find((row) => row.id === a.bookingId);
  if (!lead) throw new Error("no lead seat");
  return { lead, others: rows.filter((row) => row.id !== a.bookingId).map((row) => row.id) };
}

const diver = (bookingId = "") => ({ kind: "diver" as const, bookingId });

const afterDiveScene = scene(
  async (db, a) => {
    const clientEventId = await insertSeatMark(db, a);
    await db.execute(
      sql`update roll_call_events set effective_status = 'cleared' where client_event_id = ${clientEventId}`,
    );
    const [observation] = await db
      .insert(boardingObservations)
      .values({
        shopId: a.shopId,
        tripId: a.tripId,
        bookingId: a.bookingId,
        clientKey: "swept-observation",
        recordedByPersonId: a.staffId,
      })
      .returning({ id: boardingObservations.id });
    await db
      .insert(incidentReportPeople)
      .values({
        shopId: a.shopId,
        reportId: a.reportId,
        bookingId: a.bookingId,
        involvement: "affected",
      })
      .onConflictDoNothing();
    const refusedId = randomUUID();
    await db.insert(offlineReviewRefusals).values({ shopId: a.shopId, clientEventId: refusedId });
    return {
      clientEventId,
      refusedId,
      newRefusalId: randomUUID(),
      observationId: observation?.id ?? "",
    };
  },
  ({ shopId, staffId }, { clientEventId, refusedId, newRefusalId, observationId }, a) => {
    const subject = {
      shopId,
      tripId: a.tripId,
      checkpoint: "after_dive_1" as const,
      bookingId: a.bookingId,
    };
    const missing = { kind: "diver" as const, bookingId: a.bookingId };
    const onTrip = { shopId, tripId: a.tripId, subject: missing };
    return [
      call(departuresMayBeAtSea, {
        shopId,
        departures: [{ tripId: a.tripId, startsAt: a.now }],
        now: a.now,
      }),
      call(heldAtTheDoor, {
        shopId,
        tripId: a.tripId,
        startsAt: new Date(a.now.getTime() - 60_000),
        now: a.now,
        bookingIds: [a.bookingId],
      }),
      call(dismissBoardingObservation, {
        shopId,
        tripId: a.tripId,
        observationId,
        actorPersonId: staffId,
      }),
      call(observationStanding, shopId, observationId),
      call(openBoardingObservationsByTrip, shopId, [a.tripId]),
      call(spendOpenSightingsOfSeat, shopId, a.bookingId, a.now),
      call(affectedSubjects, shopId, a.reportId),
      call(subjectRollCallEvents, onTrip),
      call(subjectOnDeparture, onTrip),
      call(rollCallHasThemBack, { shopId, tripId: a.tripId, subjects: [missing] }),
      call(lockReviewConfirmation, shopId, refusedId),
      call(refuseReviewConfirmation, shopId, newRefusalId),
      call(refreshCausalRollCall, subject),
      call(causalRetractionTarget, subject, { retractsClientEventId: clientEventId }),
      call(prepareCausalRollCall, subject, { status: "not_boarded" }),
      call(reviewPersonIsCurrent, shopId, a.personId, null, a.personId),
      call(activeCertificationReviewerId, shopId, a.staffId),
    ];
  },
);

const descendantScene = scene(
  async (db, a) => {
    const captured = `client:${await insertSeatMark(db, a)}`;
    const snapshotId = randomUUID();
    const later = await insertSeatMark(db, a, {
      source: "offline",
      observedEvidenceIds: [captured],
    });
    const capture = JSON.stringify({
      offlineSnapshotId: snapshotId,
      offlineWitnessFrontier: [captured],
    });
    await db.execute(
      sql`update roll_call_events set capture_context = ${capture}::jsonb where client_event_id = ${later}`,
    );
    await insertSeatMark(db, a, {
      subjectKind: "crew",
      bookingId: null,
      crewPersonId: a.staffId,
      checkpoint: "departure",
    });
    const { causal } = await manifestRollCallReads(db, a.shopId, a.tripId);
    const crew = standingFrontier(causal, `crew:${a.staffId}`, "departure");
    return {
      captured,
      later: `client:${later}`,
      snapshotId,
      crew,
      meetingDay: causal.meetingDay,
    };
  },
  ({ shopId }, { captured, later, snapshotId, crew, meetingDay }, a) => [
    call(offlineFrontierMatches, {
      shopId,
      tripId: a.tripId,
      checkpoint: "after_dive_1",
      meetingDay: 0,
      subject: { bookingId: a.bookingId },
      snapshotId,
      captured: [captured],
      current: [later],
      observed: [later],
    }),
    call(offlineCrewFrontierValid, {
      shopId,
      tripId: a.tripId,
      personId: a.staffId,
      checkpoint: "departure",
      meetingGeneration: 0,
      incarnation: a.staffId,
      snapshotId,
      meetingDay,
      captured: crew,
      observed: crew,
    }),
  ],
);

const pushScene = scene(
  async (db, a) => {
    vi.stubEnv("DATABASE_URL", "postgres://swept.invalid/app");
    vi.stubEnv("DIVEDAY_DISABLE_EXTERNAL_HTTP", "");
    vi.stubEnv("VAPID_PUBLIC_KEY", "swept");
    vi.stubEnv("VAPID_PRIVATE_KEY", "swept");
    vi.stubEnv("VAPID_SUBJECT", "mailto:swept@example.com");
    const trip = await insertTrip(db, a.shopId, {
      startsAt: new Date(nowDate().getTime() - 60_000),
    });
    await insertBooking(db, { shopId: a.shopId, tripId: trip.id, personId: a.personId });
    await db.insert(pushSubscriptions).values({
      shopId: a.shopId,
      personId: a.staffId,
      endpoint: "https://push.invalid/swept",
      p256dh: "swept",
      auth: "swept",
    });
    await db.insert(manifestRevisions).values({ shopId: a.shopId, tripId: trip.id, revision: 2 });
    return trip.id;
  },
  ({ shopId }, tripId, a) => [
    call(manifestRevision, shopId, tripId),
    call(publishManifestEvent, shopId, tripId),
    call(publishManifestEventsForPerson, shopId, a.personId),
  ],
);

const witnessScene = scene(
  async (db, a) => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    await insertSeatMark(db, a, { checkpoint: "departure" });
    await insertSeatMark(db, a, {
      subjectKind: "crew",
      bookingId: null,
      crewPersonId: a.staffId,
      checkpoint: "departure",
    });
    const { causal } = await manifestRollCallReads(db, a.shopId, a.tripId);
    return {
      seat: standingFrontier(causal, `seat:${a.bookingId}`, "departure"),
      crew: standingFrontier(causal, `crew:${a.staffId}`, "departure"),
      meetingDay: causal.meetingDay,
      snapshotId: randomUUID(),
    };
  },
  ({ shopId }, { seat, crew, meetingDay, snapshotId }, a) => {
    const proof = (subjectKind: "seat" | "crew", subjectId: string, frontier: string[]) => ({
      snapshotId,
      meetingDay,
      witness: signRollCallWitness({
        shopId,
        tripId: a.tripId,
        snapshotId,
        subjectKind,
        subjectId,
        checkpoint: "departure",
        meetingDay,
        meetingGeneration: 0,
        assignmentGeneration: 0,
        frontier,
        originalPersonId: subjectKind === "seat" ? a.personId : a.staffId,
      }),
    });
    const crewProof = proof("crew", a.staffId, crew);
    const seatProof = proof("seat", a.bookingId, seat);
    return [
      signedForCaller(
        crewProof.witness,
        call(
          liveCrewCaptureValid,
          {
            shopId,
            tripId: a.tripId,
            personId: a.staffId,
            checkpoint: "departure",
            meetingGeneration: 0,
            incarnation: a.staffId,
          },
          crewProof,
          meetingDay,
        ),
      ),
      signedForCaller(
        seatProof.witness,
        call(
          validateOfflineRollCallCapture,
          {
            shopId,
            tripId: a.tripId,
            bookingId: a.bookingId,
            meetingDay,
            liveRecountProof: seatProof,
          },
          "departure",
          {
            personId: a.personId,
            identityUnconfirmedAt: null,
            offlineMeetingGeneration: 0,
            offlineAssignmentGeneration: 0,
          },
        ),
      ),
    ];
  },
);

export const BOARDING_SCENES: readonly Scene[] = [
  scene(
    async () => {},
    ({ shopId }) => [takesNamedLock(lockBoardingCertificationEvidence, shopId, "rewrite")],
  ),
  afterDiveScene,
  scene(
    async (db, a) => {
      await insertSeatMark(db, a, {
        occurredAt: new Date(a.now.getTime() - HOUR_MS),
        status: "boarded",
        checkpoint: "departure",
        readinessStatus: "blocked",
        readinessBlockers: [],
        certificationSnapshot: [
          {
            kind: "level",
            agency: "padi",
            level: "open_water",
            specialty: null,
            identifier: "SWEPT",
            status: "verified",
            reviewedAt: null,
            reviewedByPersonId: a.staffId,
            reviewedByName: "Swept",
            imported: false,
            selfDeclared: false,
          },
        ],
        certificationSnapshotStartedAt: a.now,
        certificationSnapshotCapturedAt: a.now,
      });
      const person = await insertPerson(db, a.shopId);
      const seat = await insertBooking(db, {
        shopId: a.shopId,
        tripId: a.tripId,
        personId: person.id,
      });
      await insertSeatMark(db, a, { bookingId: seat.id, status: "not_boarded" });
    },
    ({ shopId }, _arranged, a) => [
      call(listUnaccountedForByTrip, shopId, [a.tripId]),
      call(listCountedAboardBlockedByTrip, shopId, [a.tripId]),
      call(rewriteBoardingSnapshotReviewer, shopId, [a.staffId], null),
    ],
  ),
  scene(
    async (db, a) => {
      const { lead, others } = await seatsOf(db, a);
      const [first, second, third, fourth, fifth, sixth] = others;
      const team = await formBuddyTeam(db, {
        shopId: a.shopId,
        tripId: a.tripId,
        members: [diver(first), diver(second), diver(third)],
        recordedByPersonId: a.staffId,
      });
      if (!team.ok) throw new Error(`no team (${team.reason})`);
      return { lead, teamId: team.teamId, spare: [fourth, fifth, sixth] as const, third };
    },
    ({ shopId, staffId }, { teamId, spare, third }, a) => {
      const team = { shopId, tripId: a.tripId, teamId, recordedByPersonId: staffId };
      return [
        call(listTripBuddyTeams, shopId, a.tripId),
        call(listTripBuddyTeamEvents, shopId, a.tripId),
        call(formBuddyTeam, {
          shopId,
          tripId: a.tripId,
          members: [diver(spare[0]), diver(spare[1])],
          recordedByPersonId: staffId,
        }),
        call(formBuddyTeamInTx, {
          shopId,
          tripId: a.tripId,
          members: [diver(spare[0]), diver(spare[1])],
          recordedByPersonId: staffId,
        }),
        call(addBuddyTeamMember, { ...team, member: diver(spare[0]) }),
        call(removeBuddyTeamMember, { ...team, member: diver(third) }),
        call(dissolveBuddyTeam, team),
      ];
    },
  ),
  scene(seatsOf, ({ shopId }, { lead }, a) => [
    call(
      withErasureCoordinatedBookingSend,
      { shopId, bookingId: lead.id, expectedPersonId: lead.personId },
      sent,
    ),
    call(withErasureCoordinatedPersonSend, { shopId, personId: a.personId }, sent),
  ]),
  scene(
    async () => ({ snapshotId: randomUUID() }),
    ({ shopId, staffId }, { snapshotId }, a) => {
      const token = signOfflineErasureEpoch({
        shopId,
        tripId: a.tripId,
        snapshotId,
        epoch: 999,
        snapshotRevision: 1,
      });
      return [
        signedForCaller(
          token,
          call(withheldOfflineRollCallNoteDisposition, {
            shopId,
            tripId: a.tripId,
            recordedByPersonId: staffId,
            snapshotId,
            token,
            note: "Swept note",
            bookingId: a.bookingId,
          }),
        ),
        call(createChecklistItem, { shopId, personId: a.staffId, label: "Swept line" }),
        call(createChecklistItem, { shopId, personId: staffId, label: "Swept line" }),
        call(deleteChecklistItem, { shopId, personId: staffId, itemId: a.itemId }),
        call(reorderChecklistItems, { shopId, personId: staffId, orderedIds: [a.itemId] }),
        call(recordPreDepartureCheck, {
          shopId,
          tripId: a.tripId,
          checklistItemId: a.itemId,
          recordedByPersonId: staffId,
          status: "checked",
        }),
      ];
    },
  ),
  scene(
    async (db, a) => {
      const course = await insertCourse(db, { shopId: a.shopId });
      const trip = await insertTrip(db, a.shopId, { courseId: course.id });
      const site = await insertDiveSite(db, {
        shopId: a.shopId,
        minimumCertificationLevel: "rescue",
      });
      await db.insert(tripDives).values({ tripId: trip.id, diveNumber: 1, diveSiteId: site.id });
      await db.insert(tripScheduleDays).values(
        [0, 24].map((hours, index) => ({
          tripId: trip.id,
          dayNumber: index + 1,
          startsAt: new Date(trip.startsAt.getTime() + hours * HOUR_MS),
          endsAt: new Date(trip.endsAt.getTime() + hours * HOUR_MS),
        })),
      );
      return trip.id;
    },
    ({ shopId }, tripId) => [
      call(courseCertifiesOnTrip, shopId, tripId),
      call(getTripSiteRequirement, shopId, tripId),
      call(causalMeetingDay, { shopId, tripId }),
      call(upsertTripRequirements, {
        shopId,
        tripId,
        requiresWaiver: true,
        minimumCertificationLevel: "open_water",
        requiredSpecialties: ["deep"],
        requiresNitrox: false,
        requiresPayment: false,
      }),
    ],
  ),
  scene(
    async (db, a) => {
      const [affected] = await db
        .insert(incidentReportPeople)
        .values({
          shopId: a.shopId,
          reportId: a.reportId,
          bookingId: a.bookingId,
          involvement: "affected",
        })
        .returning({ id: incidentReportPeople.id });
      await db
        .update(incidentReports)
        .set({
          kind: "missing_diver",
          missingSubjectRowId: affected?.id,
          missingAlertRaisedAt: a.now,
          missingAlertRaisedByPersonId: a.staffId,
          missingFoundAt: a.now,
          missingFoundByPersonId: a.staffId,
        })
        .where(eq(incidentReports.id, a.reportId));
    },
    ({ shopId }, _arranged, a) => [
      call(sendMissingDiverAllClear, {
        shopId,
        reportId: a.reportId,
        origin: "https://example.com",
      }),
    ],
  ),
  descendantScene,
  pushScene,
  witnessScene,
];
