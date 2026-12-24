import type {
  latestPreDepartureChecksForTrip,
  listChecklistItems,
} from "@/db/boarding/pre-departure-check";
import type { readOfflineManifestRoster } from "@/features/boarding/offline-manifest-snapshots";
import type { OpenSnag } from "@/features/crew-and-boats/boat-snags";
import { depthWarningText } from "@/i18n/depth-labels";
import { crewBlockerText } from "@/i18n/identity-check-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  type OfflineManifestShop,
  serializeManifests,
} from "@/lib/boarding/offline-manifest-serialize";
import type { BoatSafetySection } from "@/lib/safety/boat-safety";
import { type DayWindow, rollCallDayBoundariesOf } from "@/lib/trips/trip-days";
import { snagSentences } from "./pre-departure-check-view";

/**
 * **What this phone keeps for the boat**: every checkpoint's manifest, the
 * shop's emergency reference, the boat check, the boat's open snags and its
 * safety section,
 * serialized for the offline copy — the same facts the screen is drawn from,
 * so the copy at sea cannot disagree with the page at the dock.
 */
export function offlineManifestPayload({
  roster,
  shop,
  checklistItems,
  checklistChecks,
  boatSafety,
  snags,
  meetingWindows,
  locale,
  t,
}: {
  roster: NonNullable<Awaited<ReturnType<typeof readOfflineManifestRoster>>>;
  shop: OfflineManifestShop;
  checklistItems: Awaited<ReturnType<typeof listChecklistItems>>;
  checklistChecks: Awaited<ReturnType<typeof latestPreDepartureChecksForTrip>>;
  boatSafety: BoatSafetySection | null;
  /** `openSnagsForTrip`: carried and this crew's own, in the reader's order. */
  snags: readonly OpenSnag[];
  /** The run's real windows (`trip_schedule_days`), which the page has already read. */
  meetingWindows: readonly DayWindow[] | undefined;
  locale: string;
  t: StaffTranslator;
}) {
  const boundaries = rollCallDayBoundariesOf(meetingWindows);
  return {
    ...serializeManifests({
      manifests: roster.manifests,
      shop: {
        slug: shop.slug,
        name: shop.name,
        timezone: shop.timezone,
        emergencyReference: shop.emergencyReference,
        buddyTeamsEnabled: shop.buddyTeamsEnabled,
      },
      resolveBlockerText: (blocker, diver) => crewBlockerText(t, diver, blocker),
      checklist: checklistItems.map((item) => ({
        id: item.id,
        label: item.label,
        check: checklistChecks.get(item.id),
      })),
      boatSafety,
      snags: {
        heading: t("trips.preDepartureCheck.snagsHeading"),
        items: snags.map((snag) => {
          const said = snagSentences({ snag, locale, timeZone: shop.timezone, t });
          return {
            line: said.line,
            notedBy: said.notedBy,
            ...(said.stillThere ? { stillThere: said.stillThere } : {}),
          };
        }),
      },
      resolveJuniorAdvisory: (advisory) =>
        advisory.params.verificationReasons?.length
          ? t("shared.offlineManifest.juniorCheckRequired")
          : depthWarningText(t, advisory),
    }),
    ...(boundaries ? { rollCallDayBoundaries: boundaries } : {}),
    rollCallMeetingDays: meetingWindows?.map((day) => ({
      startsAt: day.startsAt.toISOString(),
      endsAt: day.endsAt.toISOString(),
    })),
    // The device trades this for a snapshot id, revision and signed token when
    // it saves (`claimOfflineManifestSnapshot`), refused if an erasure landed
    // since these rows were read or another copy was issued since.
    readAt: {
      erasureEpoch: roster.erasureEpoch,
      snapshotRevision: roster.snapshotRevision,
      coherentSchedule: true as const,
    },
  };
}
