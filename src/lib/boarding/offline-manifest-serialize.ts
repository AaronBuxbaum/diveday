import { type DepthAdvisory, depthAdvisoryIn } from "@/lib/boarding/findings";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { mapNonEmpty, type NonEmptyList } from "@/lib/platform/non-empty-list";
import type { BoatSafetySection } from "@/lib/safety/boat-safety";
import { medicalWarningDays } from "@/lib/waivers/medical-mark";

import type { TripManifest } from "./manifest-types";
import type { OfflineManifestPayload } from "./offline-manifests";
import { offlineMedicalAlert } from "./offline-medical-alerts";
import type { ReadinessBlocker } from "./readiness";

function safetyAdvisory(
  diver: TripManifest["divers"][number],
  resolve: ((advisory: DepthAdvisory) => string) | undefined,
): { safetyAdvisoryText?: string } {
  if (!resolve || diver.identityWithheld) return {};
  const advisory = depthAdvisoryIn(diver.advisories);
  return advisory ? { safetyAdvisoryText: resolve(advisory) } : {};
}

export type OfflineManifestShop = OfflineManifestPayload["shop"] & {
  buddyTeamsEnabled?: boolean;
};

export function serializeManifests({
  manifests,
  shop,
  resolveBlockerText,
  checklist = [],
  boatSafety = null,
  snags,
  resolveJuniorAdvisory,
}: {
  manifests: Readonly<NonEmptyList<TripManifest>>;
  shop: OfflineManifestShop;
  /** The crew's sentence for a blocker (`crewBlockerText`). */
  resolveBlockerText: (blocker: ReadinessBlocker, diver: TripManifest["divers"][number]) => string;
  checklist?: ReadonlyArray<{
    id: string;
    label: string;
    check?: { occurredAt: Date; recordedByName: string; note: string | null };
  }>;
  boatSafety?: BoatSafetySection | null;
  snags?: OfflineManifestPayload["snags"];
  /** One resolved sentence per depth advisory, for confirmed seats only; never gates. */
  resolveJuniorAdvisory?: (advisory: DepthAdvisory) => string;
}): OfflineManifestPayload & { rollCallMeetingDay: number } {
  const { buddyTeamsEnabled, ...savedShop } = shop;
  const includeBuddyTeams = buddyTeamsEnabled !== false;
  const [
    {
      divers: [firstDiver],
      crew: [firstCrew],
    },
  ] = manifests;
  return {
    rollCallMeetingDay:
      firstDiver?.rollCallContext?.meetingDay ?? firstCrew?.rollCallContext?.meetingDay ?? 0,
    shop: savedShop,
    ...(boatSafety ? { boatSafety } : {}),
    ...(snags && snags.items.length > 0 ? { snags } : {}),
    checklist: {
      items: checklist.map((item) => ({
        id: item.id,
        label: item.label,
        check: item.check
          ? {
              state: "checked" as const,
              occurredAt: item.check.occurredAt.toISOString(),
              recordedByName: item.check.recordedByName,
              note: item.check.note,
            }
          : undefined,
      })),
    },
    manifests: mapNonEmpty(manifests, ({ completeness: _completeness, ...manifest }) => ({
      ...manifest,
      trip: {
        ...manifest.trip,
        startsAt: manifest.trip.startsAt.toISOString(),
        endsAt: manifest.trip.endsAt.toISOString(),
      },
      crew: manifest.crew.map((member) => ({
        id: member.id,
        fullName: member.fullName,
        roles: member.roles,
        ...(member.recountRequired ? { recountRequired: true } : {}),
        ...(member.historicalReviewRequired ? { historicalReviewRequired: true } : {}),
        // Names only, de-duplicated.
        ...(includeBuddyTeams
          ? {
              buddyTeamNames: [
                ...new Set(
                  (member.buddyTeams ?? []).flatMap((team) =>
                    team.others.map((other) => other.fullName),
                  ),
                ),
              ],
            }
          : {}),
        ...(member.clashes && member.clashes.length > 0
          ? { clashDepartures: member.clashes.map((clash) => clash.title) }
          : {}),
        rollCallContext: member.rollCallContext,
        rollCall: member.rollCall
          ? {
              state: member.rollCall.state,
              occurredAt: member.rollCall.occurredAt.toISOString(),
              recordedByName: member.rollCall.recordedByName,
              implied: member.rollCall.implied ?? false,
              ...(member.rollCall.note ? { note: member.rollCall.note } : {}),
            }
          : undefined,
      })),
      // Field by field, matching the allow-list: no age, minor status or birthday
      // (H-20260730-minimum-age-gate-data). A held seat is withheld first
      // (H-20260916-unconfirmed-identity-withhold-cost).
      divers: manifest.divers.map(withholdHeldSeatParticulars).map((diver) => ({
        bookingId: diver.bookingId,
        ...(diver.personId && !diver.identityWithheld ? { personId: diver.personId } : {}),
        fullName: diver.fullName,
        ...(diver.recountRequired ? { recountRequired: true } : {}),
        ...(diver.historicalReviewRequired ? { historicalReviewRequired: true } : {}),
        ...(diver.identityWithheld ? { identityWithheld: true as const } : {}),
        ...(diver.identityWithheld && diver.heldEmergencyContact
          ? { heldEmergencyContact: diver.heldEmergencyContact }
          : {}),
        emergencyContactName: diver.emergencyContactName,
        emergencyContactPhone: diver.emergencyContactPhone,
        rentalFit: diver.rentalFit,
        nitroxRequested: diver.nitroxRequested,
        ...safetyAdvisory(diver, resolveJuniorAdvisory),
        participantType: diver.participantType,
        bookedAs: diver.bookedAs,
        ...(diver.dietaryNote ? { dietaryNote: diver.dietaryNote } : {}),
        checkedIn: diver.checkedIn,
        notHere: diver.notHere,
        ...(diver.notHere && diver.turnedAway ? { turnedAway: true as const } : {}),
        ...(diver.runningLateAt ? { runningLateAt: diver.runningLateAt.toISOString() } : {}),
        ...offlineMedicalWarnings(diver.medicalWaiver, shop.timezone, diver.riderMedicalHold),
        ...offlineMedicalAlert(diver),
        ...(!diver.identityWithheld && diver.trainingDive
          ? { trainingDive: diver.trainingDive }
          : {}),
        ...(diver.trainingMarkCleared ? { trainingMarkCleared: diver.trainingMarkCleared } : {}),
        // Names only: the dock copy must not be able to compute divergence.
        ...(includeBuddyTeams
          ? { buddyTeamNames: (diver.buddyTeam?.others ?? []).map((other) => other.fullName) }
          : {}),
        email: null,
        readiness: {
          status: diver.readiness.status,
          blockers: diver.readiness.blockers.map((blocker) => ({
            code: blocker.code,
            text: resolveBlockerText(blocker, diver),
          })),
        },
        rollCallContext: diver.rollCallContext,
        rollCall: diver.rollCall
          ? {
              state: diver.rollCall.state,
              occurredAt: diver.rollCall.occurredAt.toISOString(),
              recordedByName: diver.rollCall.recordedByName,
              // A carried-forward default must never read as an explicit result.
              implied: diver.rollCall.implied ?? false,
              ...(diver.rollCall.note ? { note: diver.rollCall.note } : {}),
            }
          : undefined,
      })),
    })),
  };
}

/** The days the live roll call warns on, and nothing else; empty when none. */
function offlineMedicalWarnings(
  mark: TripManifest["divers"][number]["medicalWaiver"],
  timeZone: string,
  riderHold: TripManifest["divers"][number]["riderMedicalHold"],
): { medicalWarnings?: NonNullable<OfflineDiverRow["medicalWarnings"]> } {
  const days = medicalWarningDays(mark, timeZone, riderHold);
  return Object.keys(days).length > 0 ? { medicalWarnings: days } : {};
}

type OfflineDiverRow = OfflineManifestPayload["manifests"][number]["divers"][number];
