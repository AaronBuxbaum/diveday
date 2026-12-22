import type { DiveParticipation } from "@/lib/after-the-dive/dive-participation";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import { rollCallCheckpointOrdinal } from "@/lib/boarding/roll-call";
import type { bindManifestActions } from "./bound-actions";
import type { CrewRollCallContext } from "./CrewRollCall";
import type { DiverRollCallContext } from "./diver-roll-call-context";
import { departureCaptain } from "./emergency-text";

type ManifestActions = ReturnType<typeof bindManifestActions>;

/**
 * One set of facts per roll-call list, read by the live Deck and by the packet's paper alike, so the
 * two can never disagree about who is listed or what was recorded.
 */
export function manifestRollCallProps({
  manifest,
  checkpoint,
  isDeparture,
  rollCallClosed,
  actions,
  ...shared
}: {
  idPrefix: string | undefined;
  manifest: Pick<TripManifest, "divers" | "crew" | "trip">;
  checkpoint: RollCallCheckpoint;
  isDeparture: boolean;
  shopSlug: string;
  tripId: string;
  locale: string;
  timezone: string;
  notesByBooking: DiverRollCallContext["notesByBooking"];
  todayTrailBySubject: DiverRollCallContext["todayTrailByBooking"];
  rollCallClosed: boolean;
  actions: ManifestActions;
  buddyTeamLabel: DiverRollCallContext["buddyTeamLabel"];
  /** The shop's name, for the drafted emergency text. */
  shopName: string;
  /** The newest participation note per seat and dive. */
  diveParticipation: ReadonlyMap<string, ReadonlyMap<number, DiveParticipation>>;
  t: DiverRollCallContext["t"];
}): { divers: DiverRollCallContext; crew: CrewRollCallContext } {
  const { idPrefix, shopSlug, tripId, locale, timezone, buddyTeamLabel, t } = shared;
  const emergencyText = {
    shopName: shared.shopName,
    tripTitle: manifest.trip.title,
    startsAt: manifest.trip.startsAt,
    captainName: departureCaptain(manifest.crew),
    locale,
    timezone,
  };
  return {
    divers: {
      idPrefix,
      divers: manifest.divers,
      crew: manifest.crew,
      checkpoint,
      isDeparture,
      exceedsNoDecoLimits: manifest.trip.exceedsNoDecoLimits,
      shopSlug,
      tripId,
      locale,
      timezone,
      notesByBooking: shared.notesByBooking,
      todayTrailByBooking: shared.todayTrailBySubject,
      rollCallClosed,
      addPrivateNoteAction: actions.addPrivateNote,
      // After a dive only: the note is about that dive, and the dock has none.
      diveParticipation: isDeparture
        ? undefined
        : {
            diveNumber: rollCallCheckpointOrdinal(checkpoint),
            bySeat: (bookingId: string) =>
              shared.diveParticipation.get(bookingId)?.get(rollCallCheckpointOrdinal(checkpoint)) ??
              "unknown",
            action: actions.recordDiveParticipation,
          },
      missingDiver: actions.missingDiver,
      buddyTeamLabel,
      // The medical-alert reads, and the words a "Print with medical alerts"
      // packet carries (`TripPacket`).
      ...actions.medicalAlert,
      emergencyText,
      t,
    },
    crew: {
      crew: manifest.crew,
      idPrefix,
      divers: manifest.divers,
      checkpoint,
      isDeparture,
      locale,
      timezone,
      todayTrailBySubject: shared.todayTrailBySubject,
      missingDiver: actions.missingDiver,
      buddyTeamLabel,
      emergencyText,
      t,
    },
  };
}
