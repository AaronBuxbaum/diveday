import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { recordManifestRead } from "@/features/platform/e2e-test-routes";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { shopPath } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { DeparturePaperIdentity } from "../_components/DeparturePaperIdentity";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { CancelledRollCallBanner } from "./_components/CancelledRollCallBanner";
import { CheckpointSwitch } from "./_components/CheckpointSwitch";
import { DeckDetails } from "./_components/DeckDetails";
import { DeckRollCall } from "./_components/DeckRollCall";
import { DeckStatus } from "./_components/DeckStatus";
import { deckAttentionNeeded } from "./_components/deck-attention";
import { deckCountView } from "./_components/deck-count-view";
import { executedDiveLogView } from "./_components/executed-dive-copy";
import { headCountView } from "./_components/head-count-view";
import { ManifestRosterCommit } from "./_components/ManifestRosterCommit";
import { readManifestHistoryCookie } from "./_components/manifest-history-cookie";
import type { ManifestSearchParams } from "./_components/manifest-search-params";
import { manifestSpecies } from "./_components/manifest-species";
import { type ReadyManifestView, readManifestView } from "./_components/manifest-view";
import { offlineManifestPayload } from "./_components/offline-payload";
import { SummaryPanel } from "./_components/SummaryPanel";

/** Every word the deck's client controls read, and no more: this route has a script budget. */
export const MANIFEST_WORDS = [
  "deskAssists.sightings",
  "manifest.checkpointGap.setPlan",
  "manifest.deckCount",
  "manifest.participation",
  "manifest.seen",
  "manifest.stage",
  "shared.connectivity",
  "trips.preDepartureCheck",
  "words.busy.adding",
  "words.busy.saving",
  "trips.offlineManifestManager",
  "shared.offlineManifest.reconcile",
  "shared.rollCallCheckpoint",
  "manifest.onThisPhone",
  "manifest.medicalAlertsOnThisPhone",
  "manifest.medicalAlertShow",
  "manifest.medicalAlertShowing",
  "manifest.medicalAlertShowHint",
  "manifest.medicalAlertShowFailed",
  "manifest.medicalAlertNotReviewed",
  "manifest.medicalAlertNoSignal",
  "manifest.medicalAlertFromSavedCopy",
  "manifest.medicalAlertEmergencyOffer",
  "manifest.medicalAlertEmergencyConfirmBody",
  "manifest.medicalAlertEmergencyConfirm",
  "manifest.medicalAlertEmergencyCancel",
  "manifest.medicalAlertEmergencyNoSignal",
  "manifest.medicalAlertEmergencyNotYet",
  "manifest.medicalAlertEmergencyClosed",
] as const;

function deckAttention(view: ReadyManifestView, t: StaffTranslator) {
  const { manifest, checkpoint, isDeparture } = view;
  const headCount = headCountView({ manifest, checkpoint, isDeparture });
  const { alerted } = view.reader;
  if (!deckAttentionNeeded({ manifest, checkpoint, alerted, headCount })) return undefined;
  // One definition, shared with the offline copy: divers *and* crew (DOM-H1,
  // ADR 20260804-crew-roll-call-is-per-person). This used to be written inline
  // here and again in OfflineManifestView as `totalDivers > 0 && awaiting === 0`,
  // which counted booked divers only — so a checkpoint could read complete with
  // a divemaster still in the water.
  const { completeness } = manifest;
  return (
    <SummaryPanel
      checkpoint={checkpoint}
      isDeparture={isDeparture}
      rollCallComplete={completeness.complete}
      completeness={completeness}
      summary={manifest.summary}
      {...headCount}
      t={t}
    />
  );
}

export async function TripManifestPageBody({
  surface,
  params: { shopSlug, id: tripId },
  searchParams: { checkpoint: requestedCheckpoint, buddyError },
}: StaffPageBodyProps<{ shopSlug: string; id: string }, ManifestSearchParams>) {
  const { db, shop, session } = surface;
  const rosterRead = readManifestHistoryCookie((await headers()).get("cookie"), tripId);
  // Staff read dates in the language their own device asks for, same
  // negotiation as the public pages (docs ADR 20260729-diver-copy-localization).
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  // Counts Roll call's own roster reads only; the Trip page reads the same view for its cards.
  if (runtimeMode().e2eHarness) recordManifestRead(tripId);
  // The readers and views this tab shares with the packet's manifest sheet.
  const view = await readManifestView({
    db,
    shop,
    session,
    shopSlug,
    tripId,
    requestedCheckpoint,
    buddyError,
    locale,
    t,
  });
  if (view.status === "missing") notFound();
  // A checkpoint this plan lacks leaves the address bar, never opening the dock.
  if (view.status === "stale") redirect(shopPath(shopSlug, "trips", tripId, "manifest"));
  const {
    boatCheck,
    plannedDives,
    executedDives,
    liveDiveSites,
    vessel,
    cancelled,
    completeManifests,
    offlineRoster,
    boatSafety,
    checkpoint,
    isDeparture,
    manifest,
    emergencyReference,
    rollCall,
    boatPaper,
    checklistProps,
    stage,
    dockDesk,
    paperIdentity,
    deckCounts,
  } = view;
  const species = manifestSpecies(locale, view.fieldGuides);
  // What the captain counted on deck, beside who is marked aboard.
  const deckCount = deckCountView(manifest, checkpoint, deckCounts);
  const diveLog = isDeparture
    ? null
    : executedDiveLogView({
        plannedDives,
        executedDives,
        liveDiveSites,
        ...species,
        locale,
        timeZone: shop.timezone,
        depthUnit: shop.depthUnit,
        t,
      });

  const renderId = randomUUID();
  const payload = offlineManifestPayload({
    roster: view.offlineRoster,
    shop: { ...shop, emergencyReference: view.emergencyReference },
    ...view.boatCheck,
    boatSafety: view.boatSafety,
    meetingWindows: view.stageStrip.meetingWindows,
    locale,
    t,
  });
  return (
    <>
      <DeparturePaperIdentity {...view.paperIdentity}>
        <BoatTabPaper
          {...{ tripId, shop, shopSlug, checkpoint, diveLog, cancelled, manifest, t }}
          paperIdentity={view.paperIdentity}
          boatSafety={view.boatSafety}
          rollCall={view.rollCall}
          boatPaper={view.boatPaper}
          stage={view.stage}
          dockDesk={view.dockDesk}
          manifests={view.completeManifests}
          vesselName={view.vessel?.name ?? null}
          checklist={checklistProps}
        />
        <div className="boat-mode" data-roll-call-surface>
          <CancelledRollCallBanner state={cancelled} t={t} />
          <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={MANIFEST_WORDS}>
            <DeckRollCall
              exit={
                <Link
                  href={shopPath(shopSlug, "trips", tripId)}
                  className={buttonClass({ variant: "link", className: "min-h-11" })}
                >
                  {t("manifest.deck.return")}
                </Link>
              }
              view={view}
              payload={payload}
              buddiesEnabled={shop.buddyTeamsEnabled}
              status={
                <DeckStatus {...{ view, surface, renderId, rosterRead, deckCount, locale, t }} />
              }
              // **The counts are tabs across the top** (ADR 20261117-trip-page-clock):
              // the dock, then one after each planned dive, so the count after a
              // dive is one tap away rather than behind More.
              checkpoint={
                <>
                  {/* The tabs name the count and "Trip" leads back to the boat's
                    own page, so no title line spends a phone's height (ADR
                    20261114-trip-folio-and-individual-deck: routine roll call
                    fits one small phone screen). */}
                  <CheckpointSwitch
                    manifests={completeManifests}
                    checkpoint={checkpoint}
                    shopSlug={shopSlug}
                    tripId={tripId}
                    t={t}
                  />
                </>
              }
              attention={deckAttention(view, t)}
              details={<DeckDetails {...{ view, shop, payload, species, deckCount, locale, t }} />}
            />
          </StaffIntlProvider>
        </div>
      </DeparturePaperIdentity>
      <ManifestRosterCommit
        tripId={tripId}
        renderId={renderId}
        renderToken={rosterRead}
        checkpoint={checkpoint}
      />
    </>
  );
}
