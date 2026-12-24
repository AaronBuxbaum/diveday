import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { recordManifestRead } from "@/features/platform/e2e-test-routes";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { shopPath } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { DeparturePaperIdentity } from "../_components/DeparturePaperIdentity";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { CancelledRollCallBanner } from "./_components/CancelledRollCallBanner";
import { CheckpointSwitch } from "./_components/CheckpointSwitch";
import { DeckCountNote } from "./_components/DeckCount";
import { DeckDetails } from "./_components/DeckDetails";
import { DeckRollCall } from "./_components/DeckRollCall";
import { deckAttentionNeeded } from "./_components/deck-attention";
import { deckCountView } from "./_components/deck-count-view";
import { executedDiveLogView } from "./_components/executed-dive-copy";
import { headCountView } from "./_components/head-count-view";
import { ManifestRosterCommit } from "./_components/ManifestRosterCommit";
import { readManifestHistoryCookie } from "./_components/manifest-history-cookie";
import type { ManifestSearchParams } from "./_components/manifest-search-params";
import { manifestSpecies } from "./_components/manifest-species";
import { readManifestView } from "./_components/manifest-view";
import { offlineManifestPayload } from "./_components/offline-payload";
import { PreDepartureCheckList } from "./_components/PreDepartureCheckList";
import { RosterFreshness } from "./_components/RosterFreshness";
import { SummaryPanel } from "./_components/SummaryPanel";

/** Every word the deck's client controls read, and no more: this route has a script budget. */
const DECK_COPY = [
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
] as const;

export async function TripManifestPageBody({
  surface: { db, shop, session },
  params: { shopSlug, id: tripId },
  searchParams: { checkpoint: requestedCheckpoint, buddyError },
}: StaffPageBodyProps<{ shopSlug: string; id: string }, ManifestSearchParams>) {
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
  const { checkpoint, isDeparture, manifest, cancelled, checklistProps } = view;
  const species = manifestSpecies(locale, view.fieldGuides);
  const headCount = headCountView({ manifest, checkpoint, isDeparture });
  // What the captain counted on deck, beside who is marked aboard.
  const deckCount = deckCountView(manifest, checkpoint, view.deckCounts);
  const diveLog = isDeparture
    ? null
    : executedDiveLogView({
        plannedDives: view.plannedDives,
        executedDives: view.executedDives,
        liveDiveSites: view.liveDiveSites,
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
          <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={DECK_COPY}>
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
                <>
                  <RosterFreshness
                    {...{ tripId, locale }}
                    shop={shop}
                    sessionId={session.user.sessionId}
                    read={view}
                    checkpoint={checkpoint}
                    renderId={renderId}
                    rosterRead={rosterRead}
                    t={t}
                    compact
                  />
                  <DeckCountNote comparison={deckCount.comparison} t={t} />
                  {isDeparture ? (
                    <div className="mt-4">
                      <PreDepartureCheckList {...checklistProps} />
                    </div>
                  ) : null}
                </>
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
                    manifests={view.completeManifests}
                    checkpoint={checkpoint}
                    shopSlug={shopSlug}
                    tripId={tripId}
                    t={t}
                  />
                </>
              }
              attention={
                deckAttentionNeeded({
                  manifest,
                  checkpoint,
                  alerted: view.reader.alerted,
                  headCount,
                }) ? (
                  <SummaryPanel
                    checkpoint={checkpoint}
                    isDeparture={isDeparture}
                    rollCallComplete={manifest.completeness.complete}
                    completeness={manifest.completeness}
                    summary={manifest.summary}
                    {...headCount}
                    t={t}
                  />
                ) : undefined
              }
              details={<DeckDetails {...{ view, shop, deckCount, species, payload, locale, t }} />}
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
