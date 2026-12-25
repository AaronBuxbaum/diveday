import { BoatSafetyNotices } from "@/components/BoatSafetyNotices";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import type { requireShopSurface } from "@/features/accounts/session";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { CatchUpStrip } from "./CatchUpStrip";
import { DeckCountPanel } from "./DeckCount";
import { DockDesk } from "./DockDesk";
import type { deckCountView } from "./deck-count-view";
import { ManifestDeviceSettings } from "./ManifestDeviceSettings";
import { ManifestMilestones } from "./ManifestMilestones";
import { catchUpStripView } from "./manifest-copy";
import type { manifestSpecies } from "./manifest-species";
import type { ReadyManifestView } from "./manifest-view";
import { OnThisPhoneCard } from "./OnThisPhoneCard";
import { PreDepartureCheckList } from "./PreDepartureCheckList";
import { SeenGroup } from "./SeenGroup";
import { StageStrip } from "./StageStrip";
import { seenGroupView } from "./seen-group-view";
import { TripPlanSection } from "./TripPlanSection";
import { tripPlanRows } from "./trip-plan-rows";

/** Everything behind the Deck's Details: the stage, the boat, the plan, what was seen and this phone. */
export function DeckDetails({
  view,
  shop,
  payload,
  species,
  deckCount,
  locale,
  t,
}: {
  view: ReadyManifestView;
  shop: Awaited<ReturnType<typeof requireShopSurface>>["shop"];
  payload: OfflineManifestPayload;
  species: ReturnType<typeof manifestSpecies>;
  deckCount: ReturnType<typeof deckCountView>;
  locale: string;
  t: StaffTranslator;
}) {
  const {
    plannedDives,
    catchUp,
    meetingPoint,
    siteHistory,
    cancelled,
    departureManifest,
    boatSafety,
    checkpoint,
    isDeparture,
    manifest,
    actionContext,
    actions,
    emergencyCopy,
    emergencyReference,
    checklistProps,
    stage,
    dockDesk,
  } = view;
  const { tripId } = actionContext;
  const { completeness } = manifest;
  const seen = seenGroupView({
    checkpoint,
    actionContext,
    departureStartsAt: departureManifest.trip.startsAt,
    executedDives: view.executedDives,
    plannedDives,
    loggedSightings: view.loggedSightings,
    shopPickedSpecies: view.shopPickedSpecies,
    ...species,
    sightingsOn: shop.sightingsEnabled,
    t,
  });
  const catchUpStrip = catchUpStripView(catchUp, locale, shop.timezone, t);
  return (
    <>
      <StageStrip action={actions.setTripStage} {...stage} />
      {catchUpStrip ? (
        <CatchUpStrip {...catchUpStrip} dismissAction={actions.markTripCaughtUp} />
      ) : null}
      {boatSafety ? <BoatSafetyNotices {...boatSafety} /> : null}
      {isDeparture ? null : <PreDepartureCheckList {...checklistProps} />}
      {/* Informs, never gates. A cancelled departure's
                    roll call takes no writes, and neither does its count. */}
      {cancelled === "closed" ? null : (
        <DeckCountPanel
          action={actions.recordDeckCount}
          counted={deckCount.counted}
          comparison={deckCount.comparison}
          t={t}
        />
      )}
      <DockDesk {...dockDesk} />
      {isDeparture ? (
        <TripPlanSection
          heading={t("manifest.planChange.heading")}
          {...tripPlanRows({ t, shop, plannedDives, meetingPoint, siteHistory, locale })}
        />
      ) : null}
      {/* Each dive's log is written on the Trip page, On the water, beside
                    the dive (one form, one place); the paper above still prints it. */}
      {!isDeparture && seen ? <SeenGroup {...seen} /> : null}
      <OnThisPhoneCard locale={locale} payload={payload}>
        <ManifestDeviceSettings t={t} />
      </OnThisPhoneCard>
      <EmergencyReferenceCard reference={emergencyReference} copy={emergencyCopy} />
      <ManifestMilestones
        tripId={tripId}
        checkpoint={checkpoint}
        summary={manifest.summary}
        complete={completeness.complete}
        t={t}
      />
    </>
  );
}
