"use client";

import type { ReactNode } from "react";
import { ConnectivityStatus } from "@/components/ConnectivityStatus";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import { cardSummaryClass, sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { GroupLabel } from "@/components/ui/group-label";
import { useInstantPassed } from "@/components/use-instant-passed";
import { useReportedNotice } from "@/components/use-reported-notice";
import { OfflineFreshnessPill, useDeckMutation } from "@/features/boarding/manifest-deck";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { formatDateTimeTz } from "@/lib/time/format";
import { deviceCopyFacts, removedNoteEntries } from "./device-copy";
import { useOfflineManifestSync } from "./use-offline-manifest-sync";

const viewerHref = (tripId: string) => `/offline-manifest?trip=${tripId}`;

/**
 * A rejected event is a roll-call tap that never entered the safety trail: pinned over the page in danger
 * tone just under the chrome bar, whose height it reads (`--chrome-h`), not left at the foot of the card.
 */
function RejectedNotice({
  notice,
  tripId,
  t,
}: {
  notice: string;
  tripId: string;
  t: StaffTranslator;
}) {
  return (
    <div
      data-offline-rejected-notice="true"
      className="pointer-events-none fixed inset-x-0 top-(--chrome-h) z-40 flex justify-center px-4 pt-3"
    >
      <div
        role="alert"
        className="pointer-events-auto max-w-2xl rounded-inset border border-danger/30 bg-danger-tint px-4 py-3 text-base font-semibold text-danger shadow-lg backdrop-blur"
      >
        {notice}{" "}
        <a href={viewerHref(tripId)} className={proseLinkClass}>
          {t("trips.offlineManifestManager.openOfflineRollCall")}
        </a>
      </div>
    </div>
  );
}

function RemovedNotes({ saved, t }: { saved: OfflineManifestEnvelope | null; t: StaffTranslator }) {
  const entries = removedNoteEntries(saved, t);
  if (!entries.length) return null;
  return (
    <div className="mx-auto my-3 max-w-4xl px-4 text-sm text-muted" role="status">
      <p>{t("shared.offlineManifest.reconcile.noteRemoved")}</p>
      <ul className="mt-1 list-disc ps-5">
        {entries.map(({ id, text }) => (
          <li key={id}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

/** The card's one line at rest: a stale copy must never look current, so the chip and the pill ride it. */
function DeviceCopySummary({
  held,
  facts,
  t,
}: {
  held: boolean;
  facts: ReturnType<typeof deviceCopyFacts>;
  t: StaffTranslator;
}) {
  return (
    <summary className={cardSummaryClass({ className: "group/summary min-h-14 px-4 py-3" })}>
      <SummaryCaret line="h-9" className="group-open/phone:rotate-90" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <GroupLabel
          as="h2"
          id="offline-heading"
          className="flex min-h-9 items-center group-hover/summary:underline"
        >
          {t("manifest.onThisPhone")}
        </GroupLabel>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <ConnectivityStatus
            offlineLabel={t(
              held
                ? "trips.offlineManifestManager.connectivityOfflineWithCopy"
                : "trips.offlineManifestManager.connectivityOffline",
            )}
            copy={{
              online: t("trips.offlineManifestManager.connectivityOnline"),
              onlineTitle: t("trips.offlineManifestManager.connectivityOnlineTitle"),
              offlineTitle: t("trips.offlineManifestManager.connectivityOfflineTitle"),
            }}
          />
          {facts.pendingWords ? (
            <span role="status" className="text-sm font-medium text-foreground">
              {facts.pendingWords}
            </span>
          ) : null}
          {facts.freshness ? (
            <OfflineFreshnessPill freshness={facts.freshness}>
              {facts.freshnessLabel}
            </OfflineFreshnessPill>
          ) : null}
        </span>
      </span>
    </summary>
  );
}

function DeviceCopyDetails({
  locale,
  timeZone,
  sync: { tripId, saved, message, busy, refresh },
  facts,
  t,
}: {
  locale: string;
  timeZone: string;
  sync: ReturnType<typeof useOfflineManifestSync>;
  facts: ReturnType<typeof deviceCopyFacts>;
  t: StaffTranslator;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,auto)] sm:items-start">
      <div className="min-w-0 max-w-2xl">
        <h3 className="font-semibold">{t("trips.offlineManifestManager.heading")}</h3>
        <p className="mt-1 text-sm leading-6 text-muted">
          {t("trips.offlineManifestManager.body")}
        </p>
        {/* The live region stays mounted, so an announcement is heard when one arrives. */}
        <p className="mt-2 text-sm font-medium empty:mt-0" aria-live="polite">
          {message}
        </p>
        {saved ? (
          <p className="mt-1 text-xs text-muted">
            {t("trips.offlineManifestManager.savedSummary", {
              date: formatDateTimeTz(new Date(saved.snapshot.savedAt), locale, timeZone),
              pending: String(facts.pending),
              rejected: String(facts.rejected),
            })}
          </p>
        ) : null}
        {facts.holdsMedicalAlerts ? (
          <p className="mt-1 text-xs text-muted">{t("manifest.medicalAlertsOnThisPhone")}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 sm:min-w-52">
        <button
          type="button"
          disabled={busy}
          onClick={() => refresh({ manual: true })}
          className={buttonClass({
            variant: "secondary",
            size: "boat",
            className: "w-full",
          })}
        >
          {t(
            busy
              ? "trips.offlineManifestManager.refreshingLabel"
              : "trips.offlineManifestManager.refreshNowLabel",
          )}
        </button>
        {saved ? (
          // `secondary`: the standby door must not outshout the roll call.
          <a
            href={viewerHref(tripId)}
            className={buttonClass({
              variant: "secondary",
              size: "boat",
              className: "w-full",
            })}
          >
            {t("trips.offlineManifestManager.openOfflineRollCall")}
          </a>
        ) : null}
      </div>
    </div>
  );
}

/** The "On this phone" card. `data-offline-copy="settled"` marks the first save finished, for the visual suite. */
export function OfflineManifestManager({
  payload,
  t,
  locale,
  children,
}: {
  payload: OfflineManifestPayload;
  t: StaffTranslator;
  /** Negotiated request locale, never hard-coded. */
  locale: string;
  /**
   * The rest of the "On this phone" group (push opt-in, device toggles), passed in because they are
   * per-surface; the disclosure lives here because its summary carries state with one owner.
   */
  children?: ReactNode;
}) {
  const deck = useDeckMutation();
  const sync = useOfflineManifestSync(payload, t);
  const { tripId, saved, message, settled } = sync;
  const expired = useInstantPassed(saved ? Date.parse(saved.snapshot.expiresAt) : Number.NaN);
  const facts = deviceCopyFacts(saved, expired, t);
  useReportedNotice(deck?.setDeviceNotice, facts.deckNotice(message));

  return (
    <>
      {facts.rejectedWords ? (
        <RejectedNotice notice={facts.rejectedWords} tripId={tripId} t={t} />
      ) : null}
      <RemovedNotes saved={saved} t={t} />
      {/* The "On this phone" group as one line at rest (ADR 20260827-the-departure-is-two-working-surfaces). */}
      <section
        data-offline-copy={settled || !tripId ? "settled" : "pending"}
        className={sectionCardClass({ padding: "none" })}
        aria-labelledby="offline-heading"
      >
        <details className="group/phone">
          <DeviceCopySummary held={saved !== null} facts={facts} t={t} />
          <div className="space-y-5 px-4 pb-4 pt-3">
            <DeviceCopyDetails
              locale={locale}
              timeZone={payload.shop.timezone}
              sync={sync}
              facts={facts}
              t={t}
            />
            {/* `empty:hidden`: the passed rows often render nothing, and a separator above nothing is a stray rule. */}
            <div className="border-t border-border pt-5 empty:hidden">{children}</div>
          </div>
        </details>
      </section>
    </>
  );
}
