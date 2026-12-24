import { and, eq, inArray } from "drizzle-orm";
import { listTripBuddyTeams } from "@/db/boarding/buddy-team-reads";
import { listTripReadiness } from "@/db/boarding/readiness";
import { manifestRollCallReads } from "@/db/boarding/roll-call-manifest-reads";
import { recountApplies, recountHasUnknownDay } from "@/db/boarding/roll-call-recount";
import type { AppDb, DbExecutor } from "@/db/client";
import { welcomeCueInputsByBooking } from "@/db/day/welcome-cues";
import { listTripGearAssignments } from "@/db/gear/gear";
import { verifiedNitroxPersonIds } from "@/db/gear/nitrox";
import { rentalFitByBooking } from "@/db/gear/rental-fit";
import { queryAll } from "@/db/platform/query-helpers";
import { bookingsWithMedicalAlert, standingReleaseByBooking } from "@/db/safety/medical-alerts";
import { includingRemoved, peopleWithRemoved } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { resolveTrainingMarks } from "@/db/training/training-mark-resolve";
import { crewClashes } from "@/db/trips/trips-crew-clashes";
import { getTripRoster } from "@/db/trips/trips-manifest";
import { getTripWithBooked } from "@/db/trips/trips-record-reads";
import type { BuddyTeammate, ManifestBuddyTeam, TripManifest } from "@/lib/boarding/manifest-types";
import {
  boardedBefore,
  buildTripManifest,
  carryForwardNotBoarded,
  isTurnedAwaySeat,
  manifestAtCheckpoint,
  RETRACTION_SUPERSEDED,
  type RollCallCheckpoint,
  type RollCallRecord,
  rollCallCheckpoints,
} from "@/lib/boarding/manifests";
import { foldRollCallEvidence } from "@/lib/boarding/roll-call-causality";
import { runningLateShown } from "@/lib/boarding/running-late";
import { seatName } from "@/lib/bookings/held-seat";
import { welcomeCueFor } from "@/lib/day/welcome-cue";
import { ageOnDate, birthdayCallout, isMinorOnDate } from "@/lib/people/age";
import { diverPhotoDisplayPath } from "@/lib/people/person-photo";
import { log } from "@/lib/platform/log";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { rentalFitLine } from "@/lib/trips/dive-prep";
import { medicalWaiverMark } from "@/lib/waivers/waivers";
import { trainingDiveOf } from "./aboard-reads";
import { listLatestRollCallsByCheckpoint } from "./checkpoint-reads";
import { listTripCrew } from "./crew";

type ManifestTrip = NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;
type ManifestReads = NonNullable<Awaited<ReturnType<typeof readManifest>>>;
type RosterSeats = Awaited<ReturnType<typeof getTripRoster>>;
type SeatReadinessRows = Awaited<ReturnType<typeof listTripReadiness>>;

/** Everything a departure's checkpoints are printed from, read once for all of them. */
async function readManifest(
  db: DbExecutor,
  shopId: string,
  trip: ManifestTrip,
  checkpoints: RollCallCheckpoint[],
) {
  const tripId = trip.id;
  const rollCallReads = await manifestRollCallReads(db, shopId, tripId);
  const [
    shop,
    roster,
    readinessRows,
    certified,
    fitByBooking,
    gearByBooking,
    crew,
    buddyTeams,
    standingClashes,
    welcomeInputs,
    rollCalls,
  ] = await queryAll(db, [
    // `queryAll`: a real fan-out on the pool (the manifest page), one statement
    // at a time on a transaction's single client (the offline board's
    // fence), where concurrent queries only queue and warn.
    () => getShopById(db, shopId),
    () => getTripRoster(db, shopId, tripId),
    () => listTripReadiness(db, shopId, tripId),
    () => verifiedNitroxPersonIds(db, shopId),
    () => rentalFitByBooking(db, shopId, tripId),
    // The units each booking holds on the register, so a piece it already
    // holds is not marked "no longer rented" on the rail. The
    // same read the Gear tab's prep list hands the same rule.
    () => listTripGearAssignments(db, shopId, tripId),
    () => listTripCrew(db, shopId, tripId),
    () => listTripBuddyTeams(db, shopId, tripId),
    // Who on this crew is also on another departure these hours overlap. Read
    // here rather than on the page so the offline snapshot and every other
    // consumer of a manifest carry the same fact. It answers
    // nothing for a departure that has come home, which is the rule the week
    // grid already keeps.
    () => crewClashes(db, shopId, tripId),
    // The two facts behind the welcome word: who consented, and
    // when this shop last had them on a boat. Read here rather than in the page
    // so the offline serializer and every other consumer of a manifest see the
    // same derived cue.
    () => welcomeCueInputsByBooking(db, shopId, tripId),
    () => listLatestRollCallsByCheckpoint(db, shopId, tripId, checkpoints),
  ]);
  if (!shop) return null;
  // The fact of a medical alert for the crew on each seat's standing release
  //, never its text: every staffer who opens this manifest sees
  // that one exists. Held seats are left out by `standingReleaseByBooking`.
  const releaseByBooking = standingReleaseByBooking(readinessRows);
  const alertedBookings = await bookingsWithMedicalAlert(db, shopId, releaseByBooking);
  const clearedByName = await trainingClearerNames(db, shopId, roster);
  const trainingMarks = await standingTrainingMarks(db, shopId, trip, roster);
  return {
    ...rollCallReads,
    shop,
    roster,
    readinessRows,
    certified,
    fitByBooking,
    gearByBooking,
    crew,
    buddyTeams,
    standingClashes,
    welcomeInputs,
    rollCalls,
    releaseByBooking,
    alertedBookings,
    clearedByName,
    trainingMarks,
  };
}

// When/how each diver's medical currency was last established, for spotting a
// stale medical. Digital and staff-attested paper reviews both resolve here;
// a pending/in-review record resolves to null.
// The mark carries `overriddenReferralAt` and
// `overriddenRefusal`, which one record alone cannot answer —
// so the two `getTripReadiness` already derived from the diver's whole signed
// history are put back onto it here rather than derived a second time from a
// single row.
function medicalWaiversByBooking(readinessRows: SeatReadinessRows) {
  return new Map(
    readinessRows.map((row) => {
      const mark = medicalWaiverMark(row.waiver);
      return [
        row.booking.id,
        mark
          ? {
              ...mark,
              overriddenReferralAt: row.overriddenReferralAt,
              overriddenReferral: row.overriddenReferral,
              overriddenRefusal: row.overriddenRefusal,
            }
          : null,
      ] as const;
    }),
  );
}

// Who cleared a training mark while its course forms were still owed: that clear relaxed a boarding block, so the crew sees who did it.
// Read only when such a seat is aboard.
async function trainingClearerNames(
  db: DbExecutor,
  shopId: string,
  roster: RosterSeats,
): Promise<Map<string, string>> {
  const clearedByIds = [
    ...new Set(
      roster
        .map(({ booking }) => booking.trainingClearedByPersonId)
        .filter((id): id is string => id !== null),
    ),
  ];
  return new Map(
    clearedByIds.length === 0
      ? []
      : (
          await db
            .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
            .from(includingRemoved(peopleWithRemoved))
            .where(
              and(
                eq(peopleWithRemoved.shopId, shopId),
                inArray(peopleWithRemoved.id, clearedByIds),
              ),
            )
        ).map((row) => [row.id, row.name] as const),
  );
}

// The training marks that stand on this departure, through the
// one resolver every reader shares, and whether the course's instructor is on
// its crew now: the manifest names the course a dive counts toward and warns
// when nobody aboard teaches it. Read only when a marked seat is aboard.
function standingTrainingMarks(
  db: DbExecutor,
  shopId: string,
  trip: ManifestTrip,
  roster: RosterSeats,
) {
  return resolveTrainingMarks(
    db,
    shopId,
    roster.flatMap(({ booking, person }) =>
      booking.trainingEnrollmentBookingId === null
        ? []
        : [
            {
              bookingId: booking.id,
              tripId: trip.id,
              enrollmentBookingId: booking.trainingEnrollmentBookingId,
              seat: {
                personId: person.id,
                participantType: booking.participantType,
                onCourseSession: trip.courseId !== null,
                departureStartsAt: trip.startsAt,
              },
            },
          ],
    ),
  );
}

// Buddy teams, reduced to the members who are actually aboard. A member
// whose seat was since cancelled stays listed (and dissolvable) on the teams
// panel, but is dropped here: a cancelled seat is nobody (ADR
// 20260804-buddy-teams), and an alert about a person who is not on the boat
// would be a false alarm. A crew member is aboard as long as they are still
// assigned to the trip, which `listTripCrew` is the authority on.
//
// What each row carries is the team **minus itself** — a team is a fact about
// a group, a manifest row is a fact about one body. A team left with fewer
// than two aboard puts nothing on any row: there is nobody left to diverge
// from, and the panel already shows why.
function teamsAboard({ roster, crew, buddyTeams }: ManifestReads) {
  const rosterBookingIds = new Set(roster.map(({ booking }) => booking.id));
  const crewIds = new Set(crew.map((member) => member.id));
  const teamByBooking = new Map<string, ManifestBuddyTeam>();
  // Crew accumulate a *list*: one divemaster commonly leads several groups on
  // one boat, so unlike a diver they have no "at most one team" constraint.
  const teamsByCrewId = new Map<string, ManifestBuddyTeam[]>();
  for (const team of buddyTeams) {
    const aboard = team.members.flatMap((member): BuddyTeammate[] =>
      member.kind === "diver"
        ? !member.cancelled && rosterBookingIds.has(member.bookingId)
          ? [{ kind: "diver", bookingId: member.bookingId, fullName: member.fullName }]
          : []
        : crewIds.has(member.personId)
          ? [{ kind: "crew", personId: member.personId, fullName: member.fullName }]
          : [],
    );
    if (aboard.length < 2) continue;
    for (const member of aboard) {
      const others = aboard.filter((other) =>
        member.kind === "diver"
          ? other.kind !== "diver" || other.bookingId !== member.bookingId
          : other.kind !== "crew" || other.personId !== member.personId,
      );
      const carried = { teamId: team.teamId, others };
      if (member.kind === "diver") teamByBooking.set(member.bookingId, carried);
      else
        teamsByCrewId.set(member.personId, [
          ...(teamsByCrewId.get(member.personId) ?? []),
          carried,
        ]);
    }
  }
  return { teamByBooking, teamsByCrewId };
}

function clashesByCrewMember(standingClashes: ManifestReads["standingClashes"]) {
  // One entry per (person, other departure) already, so this only groups.
  const clashesByCrewId = new Map<string, { tripId: string; title: string }[]>();
  for (const clash of standingClashes) {
    clashesByCrewId.set(clash.personId, [
      ...(clashesByCrewId.get(clash.personId) ?? []),
      { tripId: clash.otherTripId, title: clash.otherTitle },
    ]);
  }
  return clashesByCrewId;
}

function manifestTrip(trip: ManifestTrip): TripManifest["trip"] {
  return {
    id: trip.id,
    title: trip.title,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    plannedDives: trip.plannedDives,
    // The trip's configured passenger capacity. Keep this separate from the
    // certificate-capped sellable capacity: roll call reports who is aboard,
    // while the certificate has its own warning.
    capacity: trip.capacity,
    // The assigned boat's total-occupant capacity. The manifest compares it
    // with counted passengers plus counted crew.
    boatCapacity: trip.boatCapacity,
    // The certificate itself, so the head count can say when the people the
    // crew counted aboard pass it.
    certifiedPassengers: trip.certifiedPassengers,
    certifiedTotalPersons: trip.certifiedTotalPersons,
    // Printed beside souls on board, so a practice sheet is never read as a boat.
    isRehearsal: trip.isRehearsal,
    exceedsNoDecoLimits: trip.exceedsNoDecoLimits,
    // The dock-rider form stays shut on a cancelled departure.
    cancelled: trip.status === "cancelled",
  };
}

function manifestDivers(
  trip: ManifestTrip,
  reads: ManifestReads,
  teamByBooking: ReadonlyMap<string, ManifestBuddyTeam>,
) {
  const { shop, roster, certified, fitByBooking, gearByBooking, welcomeInputs } = reads;
  const { releaseByBooking, alertedBookings, clearedByName, trainingMarks } = reads;
  const readinessByBooking = new Map(reads.readinessRows.map((row) => [row.booking.id, row]));
  const medicalByBooking = medicalWaiversByBooking(reads.readinessRows);
  // Age, minor status, and birthdays are all measured on the day the boat
  // sails, in the shop's own timezone — not "today" wherever the server is.
  const tripDate = calendarDateInTimezone(trip.startsAt, shop.timezone);
  return roster.map(({ booking, person, checkedIn }) => {
    const readinessRow = readinessByBooking.get(booking.id);
    return {
      bookingId: booking.id,
      ...(!booking.identityUnconfirmedAt && !person.anonymizedAt ? { personId: person.id } : {}),
      // A held seat is named as booked here, once, so the alarm, the buddy
      // builder and every copy downstream inherit it.
      fullName: seatName(person.fullName, booking),
      photoPath:
        !booking.identityUnconfirmedAt && !person.anonymizedAt
          ? diverPhotoDisplayPath(person)
          : null,
      // Diver, snorkeler or rider — shown on the row, never used to drop it.
      participantType: booking.participantType,
      bookedAs: booking.bookedAs,
      email: person.email,
      emergencyContactName: person.emergencyContactName,
      emergencyContactPhone: person.emergencyContactPhone,
      medicalAlert: alertedBookings.has(booking.id),
      medicalAlertRelease: alertedBookings.has(booking.id)
        ? releaseByBooking.get(booking.id)
        : undefined,
      readiness: readinessRow?.readiness,
      identityClaim: booking.identityUnconfirmedAt
        ? {
            bookedAs: booking.identityBookedAs,
            // The desk's contact for the person on the seat,
            // shown in place of the matched record's, which is withheld.
            heldEmergencyContact:
              booking.heldEmergencyContactName && booking.heldEmergencyContactPhone
                ? {
                    name: booking.heldEmergencyContactName,
                    phone: booking.heldEmergencyContactPhone,
                  }
                : null,
          }
        : undefined,
      // The shop's own catalog. Without it the rail and the offline snapshot
      // read a dropped piece as an ordinary piece to fetch, and size a
      // drysuit diver's fins up over a boot that is not coming.
      // A snorkeler's line names surface kit only (ADR 20261007-participant-types).
      rentalFit: rentalFitLine(
        fitByBooking.get(booking.id) ?? null,
        shop.rentalItems,
        booking.participantType,
        (gearByBooking.get(booking.id) ?? []).map((assignment) => assignment.kind),
      ),
      nitroxRequested: booking.wantsNitrox && certified.has(person.id),
      medicalWaiver: medicalByBooking.get(booking.id) ?? null,
      riderMedicalHold: readinessRow?.riderMedicalHold ?? null,
      trainingDive: trainingDiveOf(
        trainingMarks.get(booking.id),
        booking.identityUnconfirmedAt !== null,
        readinessRow?.trainingSiteAttributionUnknown ?? true,
      ),
      trainingMarkCleared: booking.trainingClearedAt
        ? {
            reason: booking.trainingClearedReason ?? "forms_owed",
            byName: booking.trainingClearedByPersonId
              ? (clearedByName.get(booking.trainingClearedByPersonId) ?? null)
              : null,
          }
        : null,
      // Null whenever the shop holds no date of birth, so the captain's list
      // stays quiet rather than showing "unknown" down the whole boat.
      age: person.dateOfBirth ? ageOnDate(person.dateOfBirth, tripDate) : null,
      // A date of birth decides; with none, the seat's "Under 18" stamp does,
      // the same rule as the roster's Minor badge (roster-seat.ts).
      minor: person.dateOfBirth
        ? isMinorOnDate(person.dateOfBirth, tripDate)
        : Boolean(booking.minorDeclaredAt),
      birthday: birthdayCallout(person.dateOfBirth, tripDate),
      // Null unless the diver said so, and null again an hour after this boat
      // is home — the whole expiry lives in `welcomeCueFor`, so nothing here
      // has to remember to stop rendering it.
      welcomeCue: welcomeCueFor({
        ...(welcomeInputs.get(booking.id) ?? {
          sharedAt: null,
          lastDivedAt: null,
          nonDiver: false,
          diveDayCount: null,
        }),
        tripEndsAt: trip.endsAt,
      }),
      advisories: readinessRow?.advisories,
      // Said whether or not the shop still offers hotel pickups (the Features
      // page): switching the offer off stops new ones, and a diver already
      // promised a pickup is still collected.
      hotelPickupLocation: booking.hotelPickupLocation,
      pickupTime: booking.pickupTime,
      // The lunch note: where the crew actually look, as well as
      // Prep. A meal preference for the galley, never an allergy record.
      dietaryNote: booking.dietaryNote,
      // The diver's own "running late", cleared from an arrived or
      // released seat the way the arrivals list clears it.
      runningLateAt: runningLateShown({
        bookingStatus: booking.status,
        checkedIn,
        runningLateAt: booking.runningLateAt,
      }),
      // The desk's sighting, from the arrival trail (`seatCheckedIn`): never a
      // boarding, and never a seat status.
      checkedIn,
      // The other half of the same column, and the one the roster read could
      // not say before there was a writer for it: this seat was
      // released at the desk. The row stays — `getTripRoster` keeps every
      // non-cancelled booking on purpose — and now says so.
      notHere: booking.status === "no_show",
      // Seen at the desk and refused (H-20261015-who-may-turn-someone), which the row says apart from a
      // diver who never came.
      turnedAway: isTurnedAwaySeat(booking),
      // The category only (H-20261015-who-may-turn-someone); the departure log prints it on the seat's
      // "turned away" line.
      turnedAwayReason: booking.status === "no_show" ? booking.turnedAwayReason : null,
      buddyTeam: teamByBooking.get(booking.id) ?? null,
    };
  });
}

export async function getTripManifests(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripManifest[] | null> {
  const trip = await getTripWithBooked(db, shopId, tripId);
  if (!trip) return null;
  const checkpoints = rollCallCheckpoints(trip.plannedDives);
  const reads = await readManifest(db, shopId, trip, checkpoints);
  if (!reads) return null;
  const { causal, crewRollCalls, recount, crew, rollCalls } = reads;
  const onTrip = { shopId, tripId, day: causal.meetingDay };
  const { teamByBooking, teamsByCrewId } = teamsAboard(reads);
  const clashesByCrewId = clashesByCrewMember(reads.standingClashes);
  const tripInput = manifestTrip(trip);
  const diverInputs = manifestDivers(trip, reads, teamByBooking);
  // Carry a not-boarded result forward across the ordered checkpoints so an
  // after-dive list doesn't reset to "awaiting" for a diver who already left.
  const effectiveByBooking = new Map(
    diverInputs.map((diver) => [
      diver.bookingId,
      carryForwardNotBoarded(
        checkpoints.map((_, index) => (rollCalls[index] ?? new Map()).get(diver.bookingId)),
      ),
    ]),
  );
  // Crew results carry forward exactly like a diver's: a crew member marked
  // not boarded **at the dock** stays ashore at every later checkpoint until
  // an explicit result breaks the chain, and an after-dive `not_boarded` never
  // carries (it means "did not come back" — `carryForwardNotBoarded`, DOM-H3).
  const crewEffective = new Map(
    crew.map((member) => [
      member.id,
      carryForwardNotBoarded(
        checkpoints.map((checkpoint) => crewRollCalls.get(`${checkpoint}\u0000${member.id}`)),
      ),
    ]),
  );
  const historical = (subjectId: string) =>
    recountHasUnknownDay(recount, { shopId, tripId, subjectId });
  return checkpoints.map((checkpoint, index) =>
    buildTripManifest({
      trip: tripInput,
      checkpoint,
      crew: crew.map((member) => ({
        ...member,
        historicalReviewRequired: historical(`crew:${member.id}`),
        ...manifestRecount(
          recountApplies(recount, { ...onTrip, subjectId: `crew:${member.id}`, checkpoint }),
          causalRecord(
            crewEffective.get(member.id)?.[index],
            causal.contexts.get(`crew:${member.id}/${checkpoint}`),
            checkpoint,
          ),
        ),
        rollCallContext: manifestCausalContext(causal, `crew:${member.id}/${checkpoint}`),
        buddyTeams: teamsByCrewId.get(member.id) ?? [],
        clashes: clashesByCrewId.get(member.id) ?? [],
      })),
      divers: diverInputs.map((diver) => ({
        ...diver,
        historicalReviewRequired: historical(diver.bookingId),
        ...manifestRecount(
          recountApplies(recount, { ...onTrip, subjectId: diver.bookingId, checkpoint }),
          causalRecord(
            effectiveByBooking.get(diver.bookingId)?.[index],
            causal.contexts.get(`seat:${diver.bookingId}/${checkpoint}`),
            checkpoint,
          ),
        ),
        rollCallContext: manifestCausalContext(causal, `seat:${diver.bookingId}/${checkpoint}`),
        boardedEarlier: wasBoardedEarlier(effectiveByBooking, diver.bookingId, index),
      })),
    }),
  );
}

function wasBoardedEarlier(
  byBooking: Map<string, ReturnType<typeof carryForwardNotBoarded>>,
  bookingId: string,
  index: number,
) {
  return boardedBefore((byBooking.get(bookingId) ?? []).slice(0, index));
}

function manifestCausalContext(
  causal: Awaited<ReturnType<typeof manifestRollCallReads>>["causal"],
  key: string,
) {
  return causal.contexts.get(key) ?? emptyCausalContext(causal.meetingDay);
}

function manifestRecount(key: boolean, rollCall: RollCallRecord | undefined) {
  const recountRequired = key;
  return { recountRequired, rollCall: recountRequired ? undefined : rollCall };
}

export async function getTripManifest(
  db: AppDb,
  shopId: string,
  tripId: string,
  checkpoint: RollCallCheckpoint = "departure",
): Promise<TripManifest | null> {
  const manifests = await getTripManifests(db, shopId, tripId);
  return manifests ? manifestAtCheckpoint(manifests, checkpoint) : null;
}

/** Count offline retraction outcomes without putting person data in logs. */
export function logOfflineRetractionSignals(
  input: {
    shopId: string;
    tripId: string;
    status: string;
    source?: string;
    retractsClientEventId?: string;
  },
  outcome: { ok: boolean; duplicate?: boolean; reason?: string },
): void {
  if (input.source !== "offline" || input.status !== "cleared" || outcome.duplicate) return;
  if (!input.retractsClientEventId) {
    log("manifest.offline_retraction_unnamed", "info", {
      shopId: input.shopId,
      tripId: input.tripId,
    });
  }
  if (!outcome.ok && outcome.reason === RETRACTION_SUPERSEDED) {
    log("manifest.offline_retraction_superseded", "warn", {
      shopId: input.shopId,
      tripId: input.tripId,
    });
  }
}

function emptyCausalContext(
  meetingDay: number,
): import("@/lib/boarding/roll-call-causality").RollCallCausalContext {
  return {
    meetingDay,
    observedEvidenceIds: [],
    conflict: false,
    orderingUnknown: false,
    unknownMeetingDay: false,
    evidence: [],
  };
}

function causalRecord(
  record: RollCallRecord | undefined,
  context: import("@/lib/boarding/roll-call-causality").RollCallCausalContext | undefined,
  checkpoint: string,
): RollCallRecord | undefined {
  if (!context) return record;
  const projection = foldRollCallEvidence(
    context.ancestry ?? context.evidence.map((item) => ({ id: item.id, status: item.status })),
    checkpoint,
    new Set(context.observedEvidenceIds),
  );
  if (!projection.status || projection.status === "cleared") return undefined;
  const shown = context.evidence.find((item) => item.status === projection.status);
  if (!shown) return undefined;
  // The storage projection may supersede its own immutable statement;
  // attribute and undo the actual frontier fact.
  return {
    ...record,
    state: projection.status,
    occurredAt: new Date(shown.occurredAt),
    recordedByName: shown.recordedByName,
    note: shown.note,
    eventId: shown.eventId,
    evidenceConflict: context.conflict,
  };
}
