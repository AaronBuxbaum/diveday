import { randomUUID } from "node:crypto";
import { tripsPersonReadsMedicalAlertsOn } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { getTripManifests } from "@/db/boarding/manifests";
import {
  latestPreDepartureChecksForTrip,
  listChecklistItems,
} from "@/db/boarding/pre-departure-check";
import type { AppDb } from "@/db/client";
import type { getShopById } from "@/db/shop-setup/shops";
import { getShopOfflineErasureEpoch } from "@/db/shop-setup/shops";
import { departureBoatSafetyOfManifest } from "@/features/boarding/manifest-boat-safety";
import { departureVessels } from "@/features/crew-and-boats/boats";
import { boatSafetySection } from "@/i18n/boat-safety-labels";
import { savedCopyDepthText } from "@/i18n/depth-labels";
import { crewBlockerText } from "@/i18n/identity-check-labels";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { mapWithLimit } from "@/lib/boarding/map-limit";
import { signOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import type { OfflineManifestUpcomingResponse } from "@/lib/boarding/offline-manifest-identity";
import { serializeManifests } from "@/lib/boarding/offline-manifest-serialize";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import { emergencyReferenceForDeparture } from "@/lib/safety/emergency-reference";
import { nowDate } from "@/lib/time/clock";
import { rollCallDayBoundariesOf } from "@/lib/trips/trip-days";
import { readRosterAssignments, rollCallWitnessesOf } from "./roster-witnesses";
import { nextOfflineManifestSnapshotWithWindows } from "./store";

/** Shared complete, fenced roster refresh for priming and causal sync receipts. */
export async function buildOfflineManifestCopies(
  db: AppDb,
  shop: NonNullable<Awaited<ReturnType<typeof getShopById>>>,
  personId: string,
  tripIds: readonly string[],
): Promise<OfflineManifestUpcomingResponse> {
  const user = { personId };
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const now = nowDate();
  const MANIFEST_BUILD_CONCURRENCY = 3;
  const shopIdentity = {
    slug: shop.slug,
    name: shop.name,
    timezone: shop.timezone,
    // Primed with the board: it must already be on the device when the signal goes.
    emergencyReference: shop.emergencyReference,
  };
  const payloads = await mapWithLimit(
    tripIds,
    MANIFEST_BUILD_CONCURRENCY,
    async (tripId): Promise<OfflineManifestPayload | null> =>
      db.transaction(async (tx) => {
        // Snapshot id, epoch, roster and free text read under one fence: erasure either follows and sweeps
        // all of it, or precedes it and the token carries the new epoch.
        await lockBoardingCertificationEvidence(tx, shop.id, "boarding");
        const epoch = await getShopOfflineErasureEpoch(tx, shop.id);
        if (epoch === null) return null;
        const snapshot = await nextOfflineManifestSnapshotWithWindows(tx, shop.id, tripId);
        if (snapshot === null) return null;
        const { revision: snapshotRevision } = snapshot;
        const meetingWindows = snapshot.meetingWindows.length ? snapshot.meetingWindows : undefined;
        const snapshotId = randomUUID();
        // Generations before the roster: a witness may go stale, a stale roster never looks current.
        const assignments = offlineRollCallWitnessEnabled()
          ? await readRosterAssignments(tx, shop.id, tripId)
          : null;
        // The readers use only Drizzle query methods, which both executor types implement.
        const manifests = await getTripManifests(tx, shop.id, tripId);
        if (!manifests) return null;
        const [departure] = manifests;
        const checklistItems = await listChecklistItems(tx, shop.id);
        const checks = await latestPreDepartureChecksForTrip(tx, shop.id, tripId);
        const vessels = await departureVessels(tx, shop.id, [tripId]);
        const boatSafety = boatSafetySection(
          t,
          locale,
          await departureBoatSafetyOfManifest(tx, shop.id, departure, {
            timeZone: shop.timezone,
            now,
          }),
        );
        const payload = serializeManifests({
          manifests,
          shop: {
            ...shopIdentity,
            buddyTeamsEnabled: shop.buddyTeamsEnabled,
            emergencyReference: emergencyReferenceForDeparture(
              shop.emergencyReference,
              vessels.get(tripId) ?? null,
            ),
          },
          resolveBlockerText: (blocker, diver) => crewBlockerText(t, diver, blocker),
          checklist: checklistItems.map((item) => ({
            id: item.id,
            label: item.label,
            check: checks.get(item.id),
          })),
          boatSafety,
          resolveJuniorAdvisory: (advisory) => savedCopyDepthText(t, advisory),
        });
        const boundaries = rollCallDayBoundariesOf(meetingWindows);
        const copy = {
          shopId: shop.id,
          tripId,
          snapshotId,
          meetingDay: payload.rollCallMeetingDay,
          meetingGeneration: snapshot.meetingGeneration,
        };
        return {
          ...payload,
          ...(assignments
            ? { rollCallWitnesses: rollCallWitnessesOf(copy, manifests, assignments) }
            : {}),
          ...(boundaries ? { rollCallDayBoundaries: boundaries } : {}),
          rollCallMeetingDays: meetingWindows?.map((day) => ({
            startsAt: day.startsAt.toISOString(),
            endsAt: day.endsAt.toISOString(),
          })),
          snapshotId,
          erasureEpochToken: signOfflineErasureEpoch({
            shopId: shop.id,
            tripId,
            snapshotId,
            epoch,
            snapshotRevision,
          }),
        };
      }),
  );

  const served = payloads.filter((payload): payload is OfflineManifestPayload => payload !== null);
  // Read live per departure, so a refresh drops words this viewer may no longer hold.
  const servedTripIds = served.map(({ manifests: [{ trip }] }) => trip.id);
  const readable = await tripsPersonReadsMedicalAlertsOn(db, {
    shopId: shop.id,
    personId: user.personId,
    tripIds: servedTripIds,
  });
  const mayHoldMedicalAlertWords = Object.fromEntries(
    servedTripIds.map((tripId) => [tripId, readable.has(tripId)]),
  );

  const body: OfflineManifestUpcomingResponse = {
    // Always returned, even with no trips: the server-verified identity a caller uses to purge other shops'
    // device records (ADR 20260726-shopwide-offline-manifest-priming).
    shop: shopIdentity,
    payloads: served,
    // Who asked, so the device wipes medical alert words someone else saved (H-20261023-medical-alert-for-the).
    viewer: { personId: user.personId },
    mayHoldMedicalAlertWords,
  };
  return body;
}
