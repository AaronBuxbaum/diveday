import { counterIsDone, isSettledAtCounter } from "@/lib/boarding/check-in";
import { physicalPeople } from "@/lib/boarding/manifest-person-counts";
import {
  boardedBefore,
  isNotBackAboard,
  isTurnedAwayOffBoat,
  medicalHoldAfterDive,
  type RollCallCheckpoint,
  rollCallCheckpointOrdinal,
  rollCallCompleteness,
  blockedAtRail as rowBlockedAtRail,
} from "@/lib/boarding/manifests";
import {
  latestOfflineArrival,
  latestOfflineCrewRollCall,
  latestOfflineRollCall,
  offlineCounterIsOver,
  refusedOfflineArrival,
} from "@/lib/boarding/offline-manifest-latest-records";
import {
  isOfflineManifestExpired,
  type OfflineManifestEnvelope,
  offlineManifestFreshness,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { personsAboveTotalPersonsAboard } from "@/lib/safety/boat-safety";
import { keepUnitsWhole } from "@/lib/time/date-parts";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { offlinePreviousGaps } from "./checkpoint-gap-inputs";
import { deviceLocale } from "./shared";

export function liveManifestHref(
  envelope: OfflineManifestEnvelope,
  tripId: string,
  checkpoint: RollCallCheckpoint,
): string {
  return `/shop/${envelope.snapshot.shop.slug}/trips/${tripId}/manifest?checkpoint=${checkpoint}`;
}

type SavedManifest = OfflineManifestEnvelope["snapshot"]["manifests"][number];

/**
 * The counter's seats in working order, empty once the boat has gone; finished seats (`counterIsDone`)
 * sink. A diver checked in and blocked since stays in the working list.
 */
function counterSeats(envelope: OfflineManifestEnvelope, manifest: SavedManifest) {
  return (
    manifest.divers
      .map((diver) => {
        const arrival = latestOfflineArrival(
          envelope.snapshot,
          diver.bookingId,
          envelope.arrivalEvents,
        );
        /**
         * Arrival from the trail (the device queue over the copy's `checkedIn`), never the seat word. A released
         * seat stays released whatever this device queued: the desk is the authority.
         */
        const seat = {
          bookingStatus: diver.notHere ? "no_show" : "booked",
          checkedIn: !diver.notHere && Boolean(arrival),
          readiness: diver.readiness,
        };
        return {
          diver,
          arrival,
          refused: refusedOfflineArrival(diver.bookingId, envelope.arrivalEvents),
          settled: isSettledAtCounter(seat),
          done: counterIsDone(seat),
        };
      })
      // `sort` is stable, so roster order holds inside each group.
      .sort((a, b) => Number(a.done) - Number(b.done))
  );
}

function diverReadings(
  envelope: OfflineManifestEnvelope,
  manifest: SavedManifest,
  checkpoint: RollCallCheckpoint,
  freshness: ReturnType<typeof offlineManifestFreshness>,
) {
  const localStates = manifest.divers.map((diver) =>
    latestOfflineRollCall(envelope.snapshot, envelope.events, diver.bookingId, checkpoint),
  );
  // `blockedAtRail`, read off this device's taps too: a diver boarded at the dock is not blocked next count.
  const earlierCheckpoints = envelope.snapshot.manifests
    .map((entry) => entry.checkpoint)
    .filter((entry) => rollCallCheckpointOrdinal(entry) < rollCallCheckpointOrdinal(checkpoint));
  const boardedEarlier = manifest.divers.map((diver) =>
    boardedBefore(
      earlierCheckpoints.map((earlier) =>
        latestOfflineRollCall(envelope.snapshot, envelope.events, diver.bookingId, earlier),
      ),
    ),
  );
  const blockedAtRail = manifest.divers.map((diver, index) =>
    rowBlockedAtRail({
      ready: diver.readiness.status === "ready",
      isDeparture: checkpoint === "departure",
      boardedEarlier: boardedEarlier[index],
      notBackAboard: isNotBackAboard(checkpoint, localStates[index]),
    }),
  );
  // A diver boarded over a physician's "no" keeps the medical capsule after a dive.
  const medicalHold = manifest.divers.map((diver, index) =>
    medicalHoldAfterDive({
      checkpoint,
      boardedEarlier: boardedEarlier[index],
      notBackAboard: isNotBackAboard(checkpoint, localStates[index]),
      blockerCodes: diver.readiness.blockers.map((blocker) => blocker.code),
    }),
  );
  // A turned-away seat is off the boat only while this copy is current: the desk may have put the diver
  // back since. One tap too many, never "all aboard" with someone uncounted.
  const turnAwayStands = freshness === "current";
  const offBoat = manifest.divers.map(
    (diver, index) =>
      turnAwayStands &&
      isTurnedAwayOffBoat({ turnedAway: diver.turnedAway, rollCall: localStates[index] }),
  );
  return { localStates, blockedAtRail, medicalHold, offBoat };
}

function savedCopyTimes(envelope: OfflineManifestEnvelope) {
  const dateTime = cachedFormatter("dt", Intl.DateTimeFormat, deviceLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: envelope.snapshot.shop.timezone,
  });
  // With its zone: a phone in another zone would read the age wrong.
  const savedAtZoned = keepUnitsWhole(
    cachedFormatter("dtz", Intl.DateTimeFormat, deviceLocale(), {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone: envelope.snapshot.shop.timezone,
    }).formatToParts(new Date(envelope.snapshot.savedAt)),
  );
  const savedAtHeader = keepUnitsWhole(
    cachedFormatter("dtz-header", Intl.DateTimeFormat, deviceLocale(), {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone: envelope.snapshot.shop.timezone,
    }).formatToParts(new Date(envelope.snapshot.savedAt)),
  );
  return { dateTime, savedAtZoned, savedAtHeader };
}

/**
 * What the saved copy says at this checkpoint: every count, seat and crew reading, derived from the copy
 * and the checkpoint alone. Pure.
 */
export function offlineTripView(envelope: OfflineManifestEnvelope, checkpoint: RollCallCheckpoint) {
  const manifest =
    envelope.snapshot.manifests.find((entry) => entry.checkpoint === checkpoint) ??
    envelope.snapshot.manifests[0];
  // The counter reads the departure's roster at any checkpoint: checking in happens once.
  const counterManifest =
    envelope.snapshot.manifests.find((entry) => entry.checkpoint === "departure") ?? manifest;
  const counterOver = offlineCounterIsOver(counterManifest);
  // Readiness gates boarding at departure only; after a dive roll call is a head count. The server agrees.
  const isDeparture = checkpoint === "departure";
  // Kept readable only so an unsynced event is not lost; not a boarding source (H-20260724-product-now-uses-explicit).
  const expired = isOfflineManifestExpired(envelope.snapshot);
  const freshness = offlineManifestFreshness(new Date(envelope.snapshot.savedAt));
  const pending = sendableOfflineEventCount(envelope);
  const rejected = rejectedOfflineEventCount(envelope);
  const { localStates, blockedAtRail, medicalHold, offBoat } = diverReadings(
    envelope,
    manifest,
    checkpoint,
    freshness,
  );
  const countedDivers = offBoat.filter((off) => !off).length;
  const boarded = localStates.filter((state) => state?.state === "boarded").length;
  const awaiting = localStates.filter(
    (state, index) =>
      (!state || (checkpoint === "departure" && state.evidenceConflict)) && !offBoat[index],
  ).length;
  // `isNotBackAboard`, the live manifest's own predicate: offline and online must agree on who is in the water.
  const notBackAboard = localStates.filter((state) => isNotBackAboard(checkpoint, state)).length;
  // Crew results are local-first like divers'. Absence is "nobody has said": a checkpoint with a crew
  // member uncalled reads open, as online.
  const crewAssigned = manifest.crew.length;
  const crewWithState = manifest.crew.map((member) => ({
    ...member,
    state: latestOfflineCrewRollCall(envelope.snapshot, envelope.events, member.id, checkpoint),
  }));
  // The live count's certificate predicate, including changes queued on this device.
  const overTotalPersons = personsAboveTotalPersonsAboard(
    physicalPeople(
      manifest.divers.filter((_diver, index) => localStates[index]?.state === "boarded"),
      crewWithState.filter((member) => member.state?.state === "boarded"),
    ),
    manifest.trip.certifiedTotalPersons,
  );
  const completeness = rollCallCompleteness({
    checkpoint,
    totalDivers: countedDivers,
    awaiting,
    notBackAboard,
    crew: crewWithState.map((member) => ({ rollCall: member.state })),
  });
  const crewCounts = completeness.crewCounts;
  // `id`: two crew sharing a name and a role stay apart.
  const crewWithKeys = crewWithState.map((member) => ({ ...member, key: member.id }));
  const crewMissing = completeness.crewReason === "crew_not_back_aboard";
  const unresolvedSaved =
    manifest.divers.some((diver) => diver.recountRequired || diver.historicalReviewRequired) ||
    manifest.crew.some((member) => member.recountRequired || member.historicalReviewRequired);
  const rollCallComplete = completeness.complete && !unresolvedSaved;
  // The people this device counts, not the save-time `manifest.summary.totalDivers`.
  const totalDivers = countedDivers;
  // "Not boarded" carries forward, so awaiting can reach 0 with someone ashore: the celebration needs everyone boarded.
  const allBoarded = totalDivers > 0 && boarded === totalDivers && !unresolvedSaved;
  const missingDivers = manifest.divers.filter(
    (_diver, index) => !localStates[index] && !offBoat[index],
  );
  // Crew count too: a boat where only the divemaster's groups were recorded still needs the limitation stated.
  const anyBuddies =
    manifest.divers.some((diver) => (diver.buddyTeamNames ?? []).length > 0) ||
    manifest.crew.some((member) => (member.buddyTeamNames ?? []).length > 0);
  // A warning only; every checkpoint stays one tap away.
  const previousGaps = offlinePreviousGaps(envelope);
  return {
    envelope,
    checkpoint,
    manifest,
    counterManifest,
    counterOver,
    counterSeats: counterOver ? [] : counterSeats(envelope, counterManifest),
    isDeparture,
    expired,
    freshness,
    pending,
    rejected,
    localStates,
    offBoat,
    blockedAtRail,
    medicalHold,
    boarded,
    overTotalPersons,
    awaiting,
    notBackAboard,
    crewAssigned,
    physicalTotal: physicalPeople(
      manifest.divers.filter((_diver, index) => !offBoat[index]),
      manifest.crew,
    ),
    crewWithState,
    completeness,
    crewCounts,
    crewWithKeys,
    crewMissing,
    rollCallComplete,
    totalDivers,
    allBoarded,
    missingDivers,
    anyBuddies,
    previousGaps,
    ...savedCopyTimes(envelope),
  };
}

export type OfflineTripView = NonNullable<ReturnType<typeof offlineTripView>>;
