import { BoatSafetyNotices } from "@/components/BoatSafetyNotices";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import type { requireShopSurface } from "@/features/accounts/session";
import { OfflineManifestManager } from "@/features/boarding/manifest-deck";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { CatchUpStrip } from "./CatchUpStrip";
import { DeckCountPanel } from "./DeckCount";
import { DockDesk } from "./DockDesk";
import type { deckCountView } from "./deck-count-view";
import { LazySeenGroup } from "./LazySeenGroup";
import { ManifestDeviceSettings } from "./ManifestDeviceSettings";
import { ManifestMilestones } from "./ManifestMilestones";
import { catchUpStripView, offlineManifestManagerCopy } from "./manifest-copy";
import type { manifestSpecies } from "./manifest-species";
import type { readManifestView } from "./manifest-view";
import { PreDepartureCheckList } from "./PreDepartureCheckList";
import { StageStrip } from "./StageStrip";
import { seenGroupView } from "./seen-group-view";
import { TripPlanSection } from "./TripPlanSection";
import { tripPlanRows } from "./trip-plan-rows";

type ManifestView = Extract<Awaited<ReturnType<typeof readManifestView>>, { status: "ready" }>;

/**
 * **Everything one tap behind the names**: where the boat is, what the desk did since, the boat's
 * notices and checks, the count on deck and the phone's own copy. None of it holds up a roll call.
 */
export function DeckDetails({
  view,
  shop,
  deckCount,
  species,
  payload,
  locale,
  t,
}: {
  view: ManifestView;
  shop: Awaited<ReturnType<typeof requireShopSurface>>["shop"];
  deckCount: ReturnType<typeof deckCountView>;
  species: ReturnType<typeof manifestSpecies>;
  payload: OfflineManifestPayload;
  locale: string;
  t: StaffTranslator;
}) {
  const { checkpoint, isDeparture, manifest, actions } = view;
  const tripId = view.departureManifest.trip.id;
  const catchUpStrip = catchUpStripView(view.catchUp, locale, shop.timezone, t);
  const seen = seenGroupView({
    ...{ checkpoint, ...species },
    actionContext: view.actionContext,
    departureStartsAt: view.departureManifest.trip.startsAt,
    executedDives: view.executedDives,
    plannedDives: view.plannedDives,
    loggedSightings: view.loggedSightings,
    shopPickedSpecies: view.shopPickedSpecies,
    sightingsOn: shop.sightingsEnabled,
  });
  return (
    <>
      <StageStrip action={actions.setTripStage} {...view.stage} />
      {catchUpStrip ? (
        <CatchUpStrip {...catchUpStrip} dismissAction={actions.markTripCaughtUp} />
      ) : null}
      {view.boatSafety ? <BoatSafetyNotices {...view.boatSafety} /> : null}
      {isDeparture ? null : <PreDepartureCheckList {...view.checklistProps} />}
      {/* Informs, never gates. A cancelled departure's
          roll call takes no writes, and neither does its count. */}
      {view.cancelled === "closed" ? null : (
        <DeckCountPanel
          action={actions.recordDeckCount}
          counted={deckCount.counted}
          comparison={deckCount.comparison}
          t={t}
        />
      )}
      <DockDesk {...view.dockDesk} />
      {isDeparture ? (
        <TripPlanSection
          heading={t("manifest.planChange.heading")}
          {...tripPlanRows({
            ...{ t, shop, locale },
            plannedDives: view.plannedDives,
            meetingPoint: view.meetingPoint,
            siteHistory: view.siteHistory,
          })}
        />
      ) : null}
      {/* Each dive's log is written on the Trip page, On the water, beside
          the dive (one form, one place); the paper above still prints it. */}
      {!isDeparture && seen ? <LazySeenGroup {...seen} /> : null}
      <OfflineManifestManager
        locale={locale}
        payload={payload}
        copy={offlineManifestManagerCopy(t)}
      >
        <ManifestDeviceSettings t={t} />
      </OfflineManifestManager>
      <EmergencyReferenceCard reference={view.emergencyReference} copy={view.emergencyCopy} />
      <ManifestMilestones
        tripId={tripId}
        checkpoint={checkpoint}
        summary={manifest.summary}
        complete={manifest.completeness.complete}
        t={t}
      />
    </>
  );
}
