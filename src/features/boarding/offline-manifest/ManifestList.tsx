import type { ComponentProps, ReactNode } from "react";
import { Wordmark } from "@/components/Logo";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { ITEM_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { useOnline } from "@/components/use-online";
import { freshnessInkClass, OfflineFreshnessPill } from "@/features/boarding/manifest-deck";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import {
  isOfflineManifestExpired,
  type OfflineFallbackReason,
  type OfflineManifestEnvelope,
  offlineManifestFreshness,
  offlineTripHref,
} from "@/lib/boarding/offline-manifests";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { OfflineShellVersionBanner } from "./OfflineShellVersionBanner";
import { OFFLINE_NOTICE_CLASS } from "./offline-notice";
import { PendingRollCallWarning } from "./PendingRollCallWarning";
import { StatusMessage } from "./StatusMessage";
import { deviceLocale, relativeAge } from "./shared";

/** Every copy saved on this device: `/offline-manifest` with no `?trip=`. */
export function OfflineManifestList({
  t,
  shellVersionCopy,
  list,
  message,
  foreignPendingChanges = false,
  discardNotice,
  fallback = null,
  readFailed = false,
}: {
  t: OfflineManifestTranslator;
  shellVersionCopy: ComponentProps<typeof OfflineShellVersionBanner>["copy"];
  list: OfflineManifestEnvelope[] | null;
  message: string;
  foreignPendingChanges?: boolean;
  discardNotice: ReactNode;
  /** Why the worker opened this list, carried onto each trip's link. */
  fallback?: OfflineFallbackReason | null;
  /** The store read threw: copies may exist, so never say nothing is saved. */
  readFailed?: boolean;
}) {
  const online = useOnline();
  const unanswered = fallback !== null && online;
  const savedTrips = list ?? [];
  // Derived once so the count, the shop name and the rows answer about the same set; a record with no
  // manifest is dropped here.
  const savedRows = savedTrips.flatMap((saved) => {
    const tripManifest = saved.snapshot.manifests[0];
    if (!tripManifest) return [];
    return [
      {
        saved,
        tripManifest,
        freshness: offlineManifestFreshness(new Date(saved.snapshot.savedAt)),
        // An expired-but-kept record is not a boarding source: its own label rather than an age.
        expired: isOfflineManifestExpired(saved.snapshot),
      },
    ];
  });
  const needRefreshCount = savedRows.filter(
    (row) => row.expired || row.freshness !== "current",
  ).length;
  const noteLossVisible = message.includes(t("shared.offlineManifest.reconcile.noteRemovedList"));
  // The shell purges the store when another shop signs in; `null` is the window before that, where the
  // name stays on each row and never in a header over another shop's records.
  const shopNames = new Set(savedRows.map((row) => row.saved.snapshot.shop.name));
  const oneShopName = shopNames.size === 1 ? [...shopNames][0] : undefined;
  if (savedRows.length === 0) {
    // The empty state is one card. A read that threw never says no copies exist.
    return (
      <main className="boat-mode grid w-full flex-1 place-items-center px-4 py-16">
        <div className="w-full max-w-md">
          <OfflineShellVersionBanner copy={shellVersionCopy} />
          {discardNotice}
          {foreignPendingChanges ? (
            <p
              className={`mb-4 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 text-pretty`}
              role="status"
              aria-live="polite"
            >
              {t("shared.offlineManifest.reconcile.foreignPending")}
            </p>
          ) : null}
          <section
            className={sectionCardClass({ className: "flex flex-col items-center text-center" })}
          >
            <Wordmark />
            <h1 className={`mt-6 ${LEAD_TITLE_CLASS} text-balance`}>
              {readFailed
                ? t("shared.offlineManifest.list.readFailedHeading")
                : t("shared.offlineManifest.list.headingEmpty")}
            </h1>
            {unanswered ? (
              <p className="mt-2 text-muted text-pretty">
                {t("shared.offlineManifest.list.unansweredEmpty")}
              </p>
            ) : null}
            {readFailed || !unanswered ? (
              <p className="mt-2 text-muted text-pretty">
                {readFailed
                  ? t("shared.offlineManifest.single.readFailedHint")
                  : t("shared.offlineManifest.list.emptyHint")}
              </p>
            ) : null}
            {/* A plain anchor: this page is the cached shell and must not lean on the client router. */}
            <a href="/shop" className={buttonClass({ className: "mt-6" })}>
              {t("shared.notFound.backToToday")}
            </a>
            <p className="sr-only" role="status" aria-live="polite">
              <StatusMessage message={message} />
            </p>
          </section>
        </div>
      </main>
    );
  }
  return (
    <main className="boat-mode mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <OfflineShellVersionBanner copy={shellVersionCopy} />
      {discardNotice}
      <PendingRollCallWarning
        t={t}
        pending={savedRows.some(({ saved }) =>
          saved.events.some((event) => event.syncStatus === "pending"),
        )}
      />
      <ShopPageHeader
        eyebrow={t("shared.offlineManifest.list.eyebrow")}
        title={t("shared.offlineManifest.list.headingWithTrips")}
        description={oneShopName}
        meta={
          <>
            {unanswered ? (
              <p
                className={`mt-4 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 text-pretty`}
              >
                {t("shared.offlineManifest.single.unansweredBanner")}
              </p>
            ) : null}
            <p className="text-muted" role="status" aria-live="polite">
              <StatusMessage message={message} />
            </p>
            {foreignPendingChanges ? (
              <p
                className={`mt-3 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 text-pretty`}
                role="status"
                aria-live="polite"
              >
                {t("shared.offlineManifest.reconcile.foreignPending")}
              </p>
            ) : null}
            {/* Freshness said once for the group; a pill appears only on a copy that needs one. */}
            {(!unanswered || needRefreshCount > 0) &&
            (needRefreshCount > 0 || (!noteLossVisible && !foreignPendingChanges)) ? (
              <p className="mt-1 text-sm font-semibold">
                {needRefreshCount > 0
                  ? t("shared.offlineManifest.list.freshnessNeedRefresh", {
                      count: needRefreshCount,
                    })
                  : t("shared.offlineManifest.list.freshnessAllCurrent")}
              </p>
            ) : null}
          </>
        }
      />
      <ul
        className={sectionCardClass({
          padding: "none",
          className: "mt-6 divide-y divide-border overflow-hidden",
        })}
      >
        {savedRows.map(
          ({ saved, tripManifest, freshness: savedFreshness, expired: savedExpired }) => {
            const dateTime = cachedFormatter("dt", Intl.DateTimeFormat, deviceLocale(), {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: saved.snapshot.shop.timezone,
            });
            const timeZoneName = cachedFormatter("dt-zone", Intl.DateTimeFormat, deviceLocale(), {
              timeZone: saved.snapshot.shop.timezone,
              timeZoneName: "short",
            });
            // The ring goes inside: the card's `overflow-hidden` would cut an outset one.
            return (
              <li key={tripManifest.trip.id} className="first:rounded-t-panel last:rounded-b-panel">
                <a
                  href={offlineTripHref(tripManifest.trip.id, fallback)}
                  className="flex min-h-14 flex-col gap-2 rounded-[inherit] p-4 transition-colors hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:focus-ring-inset sm:flex-row sm:items-center sm:justify-between sm:p-5"
                >
                  <div>
                    <p className={ITEM_TITLE_CLASS}>{tripManifest.trip.title}</p>
                    <p className="mt-0.5 text-sm text-muted">
                      {oneShopName ? null : `${saved.snapshot.shop.name} · `}
                      {dateTime.format(new Date(tripManifest.trip.startsAt))}{" "}
                      {
                        timeZoneName
                          .formatToParts(new Date(tripManifest.trip.startsAt))
                          .find((part) => part.type === "timeZoneName")?.value
                      }{" "}
                      ·{" "}
                      {t("shared.offlineManifest.list.diverCount", {
                        count: tripManifest.summary.totalDivers,
                      })}
                    </p>
                  </div>
                  {savedExpired ? (
                    <span className="inline-flex min-h-9 items-center self-start rounded-full border border-danger/30 bg-danger-tint px-3 py-1.5 text-sm font-bold text-danger">
                      {t("shared.offlineManifest.list.expiredViewOnly")}
                    </span>
                  ) : savedFreshness === "current" ? null : (
                    // A copy no longer current names its age and what to do, never a tier word.
                    <div className="flex shrink-0 flex-col items-start gap-1 self-start">
                      <OfflineFreshnessPill freshness={savedFreshness}>
                        {t("shared.offlineManifest.list.savedAgo", {
                          ago: relativeAge(new Date(saved.snapshot.savedAt)),
                        })}
                      </OfflineFreshnessPill>
                      <span
                        className={`text-sm font-semibold ${freshnessInkClass[savedFreshness]}`}
                      >
                        {t("shared.offlineManifest.list.refreshBeforeRelying")}
                      </span>
                    </div>
                  )}
                </a>
              </li>
            );
          },
        )}
      </ul>
    </main>
  );
}
