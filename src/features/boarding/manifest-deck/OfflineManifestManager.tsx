"use client";

import { type ReactNode, useEffect, useState } from "react";
import { ConnectivityStatus } from "@/components/ConnectivityStatus";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import { cardSummaryClass, sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { GroupLabel } from "@/components/ui/group-label";
import { fill, pluralForm } from "@/i18n/fill";
import { toDiverLocale } from "@/i18n/settings";
import {
  type OfflineChecklistEvent,
  type OfflineManifestPayload,
  type OfflineRollCallEvent,
  offlineManifestFreshness,
  offlineRollCallReference,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { bookingsNeedingMedicalAlertWords } from "@/lib/boarding/offline-medical-alerts";
import { nowMs } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";
import { useDeckMutation } from "./DeckFlow";
import { LiveDeckWords } from "./LiveDeck";
import { OfflineFreshnessPill } from "./OfflineFreshnessPill";
import { type OfflineManifestSyncCopy, useOfflineManifestSync } from "./use-offline-manifest-sync";

export interface OfflineManifestManagerCopy extends OfflineManifestSyncCopy {
  // copy-type-ok: there when the rule was set
  reconcileNoteRemoved: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteEntry: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteDiverReference: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteCrewReference: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteChecklistReference: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteMarkKept: string;
  // copy-type-ok: there when the rule was set
  reconcileNoteMarkNeedsReview: string;
  // copy-type-ok: there when the rule was set
  reconcileCheckpointDeparture: string;
  // copy-type-ok: there when the rule was set
  reconcileCheckpointAfterDive: string;
  // copy-type-ok: there when the rule was set
  reconcileChecklistLocation: string;
  // copy-type-ok: there when the rule was set
  reconcileRejectedOne: string;
  // copy-type-ok: there when the rule was set
  reconcileRejectedOther: string;
  // copy-type-ok: there when the rule was set
  heading: string;
  // copy-type-ok: there when the rule was set
  body: string;
  // copy-type-ok: there when the rule was set
  connectivityOfflineWithCopy: string;
  // copy-type-ok: there when the rule was set
  connectivityOffline: string;
  // copy-type-ok: there when the rule was set
  connectivityOnline: string;
  // copy-type-ok: there when the rule was set
  connectivityOnlineTitle: string;
  // copy-type-ok: there when the rule was set
  connectivityOfflineTitle: string;
  // copy-type-ok: there when the rule was set
  freshnessCurrent: string;
  // copy-type-ok: there when the rule was set
  freshnessAging: string;
  // copy-type-ok: there when the rule was set
  freshnessStale: string;
  // copy-type-ok: there when the rule was set
  freshnessExpired: string;
  // copy-type-ok: there when the rule was set
  pendingSummaryOne: string;
  // copy-type-ok: there when the rule was set
  pendingSummaryOther: string;
  // copy-type-ok: there when the rule was set
  savedSummary: string;
  // copy-type-ok: there when the rule was set
  refreshingLabel: string;
  // copy-type-ok: there when the rule was set
  refreshNowLabel: string;
  // copy-type-ok: there when the rule was set
  openOfflineRollCall: string;
  // copy-type-ok: there when the rule was set
  groupHeading: string;
}

/** The "On this phone" card. `data-offline-copy="settled"` marks the first save finished, for the visual suite. */
// length-ok: over the limit when the rule was set
export function OfflineManifestManager({
  payload,
  locale,
  copy,
  children,
}: {
  payload: OfflineManifestPayload;
  /** Negotiated request locale, never hard-coded. */
  locale: string;
  copy: OfflineManifestManagerCopy;
  /**
   * The rest of the "On this phone" group (push opt-in, device toggles), passed in because they are
   * per-surface; the disclosure lives here because its summary carries state with one owner.
   */
  children?: ReactNode;
}) {
  const deck = useDeckMutation();
  const { tripId, saved, message, busy, settled, refresh } = useOfflineManifestSync(payload, copy);
  // Which copy's expiry has passed while this card was open: setting it redraws the card.
  const [, setExpiredCopy] = useState<string | null>(null);
  const expiresAt = saved?.snapshot.expiresAt;
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    // mutation-ok: with no copy the unreadable-expiry return below stops it the same
    if (!expiresAt) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = new Date(expiresAt).getTime() - nowMs();
      if (!Number.isFinite(remaining)) return;
      if (remaining <= 0) setExpiredCopy(expiresAt);
      // effect-ok: over the limit when the rule was set
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const holdsMedicalAlerts =
    saved?.medicalAlertsSavedBy !== undefined &&
    bookingsNeedingMedicalAlertWords(saved.snapshot.manifests).length === 0;
  const pending = saved ? sendableOfflineEventCount(saved) : 0;
  const rejected = saved ? rejectedOfflineEventCount(saved) : 0;
  const noteEvents = saved ? [...saved.events, ...saved.checklistEvents] : [];
  const removedNoteEvents = noteEvents.filter((event) => event.noteDisposition !== undefined);
  const noteEntry = (event: OfflineRollCallEvent | OfflineChecklistEvent) => {
    const isChecklist = "checklistItemId" in event;
    const subjectId = isChecklist ? event.checklistItemId : offlineRollCallReference(event);
    const subject = isChecklist
      ? fill(copy.reconcileNoteChecklistReference, { reference: subjectId.slice(-8) })
      : event.bookingId
        ? fill(copy.reconcileNoteDiverReference, { reference: subjectId.slice(-8) })
        : fill(copy.reconcileNoteCrewReference, { reference: subjectId.slice(-8) });
    const checkpoint =
      "checkpoint" in event
        ? event.checkpoint === "departure"
          ? copy.reconcileCheckpointDeparture
          : fill(copy.reconcileCheckpointAfterDive, {
              n: event.checkpoint.slice("after_dive_".length),
            })
        : copy.reconcileChecklistLocation;
    const result =
      event.syncStatus === "rejected" || ("reviewRequired" in event && event.reviewRequired)
        ? copy.reconcileNoteMarkNeedsReview
        : copy.reconcileNoteMarkKept;
    return fill(copy.reconcileNoteEntry, { subject, checkpoint, result });
  };
  const expiryMs = saved ? new Date(saved.snapshot.expiresAt).getTime() : null;
  const expired = expiryMs !== null && (!Number.isFinite(expiryMs) || expiryMs <= nowMs());
  const freshness = saved
    ? expired
      ? "stale"
      : offlineManifestFreshness(new Date(saved.snapshot.savedAt))
    : null;
  const freshnessLabel = expired
    ? copy.freshnessExpired
    : freshness === "current"
      ? copy.freshnessCurrent
      : freshness === "aging"
        ? copy.freshnessAging
        : copy.freshnessStale;

  // A rejected event is a roll-call tap that never entered the safety trail: pinned over the page in
  // danger tone with `role="alert"`, not left at the foot of the card.
  const rejectedNotice =
    rejected > 0
      ? fill(
          pluralForm(rejected, {
            one: copy.reconcileRejectedOne,
            other: copy.reconcileRejectedOther,
          }),
          { count: rejected },
        )
      : null;

  const compactNotice =
    [
      rejectedNotice,
      pending > 0
        ? fill(
            pluralForm(pending, { one: copy.pendingSummaryOne, other: copy.pendingSummaryOther }),
            { count: pending },
          )
        : null,
      expired || freshness === "stale" || freshness === "aging" ? freshnessLabel : null,
      message &&
      message !== copy.checkingDevice &&
      message !== copy.savingMessage &&
      message !== copy.reconcileCaughtUp
        ? message
        : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;
  const setDeviceNotice = deck?.setDeviceNotice;
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    setDeviceNotice?.(compactNotice);
    return () => setDeviceNotice?.(null);
  }, [compactNotice, setDeviceNotice]);

  return (
    <>
      {rejectedNotice ? (
        /** Pinned just under the chrome bar, whose height it reads (`--chrome-h`). */
        <div
          data-offline-rejected-notice="true"
          className="pointer-events-none fixed inset-x-0 top-(--chrome-h) z-40 flex justify-center px-4 pt-3"
        >
          <div
            role="alert"
            className="pointer-events-auto max-w-2xl rounded-inset border border-danger/30 bg-danger-tint px-4 py-3 text-base font-semibold text-danger shadow-lg backdrop-blur"
          >
            {rejectedNotice}{" "}
            <a href={`/offline-manifest?trip=${tripId}`} className={proseLinkClass}>
              {copy.openOfflineRollCall}
            </a>
          </div>
        </div>
      ) : null}
      {removedNoteEvents.length ? (
        <div className="mx-auto my-3 max-w-4xl px-4 text-sm text-muted" role="status">
          <p>{copy.reconcileNoteRemoved}</p>
          <ul className="mt-1 list-disc ps-5">
            {removedNoteEvents.map((event) => (
              <li key={event.clientEventId}>{noteEntry(event)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {/*
        The "On this phone" group as one line at rest (ADR 20260827-the-departure-is-two-working-surfaces).
        The connectivity chip and freshness pill ride the summary: a stale copy must never look current.
      */}
      <section
        data-offline-copy={settled || !tripId ? "settled" : "pending"}
        className={sectionCardClass({ padding: "none" })}
        aria-labelledby="offline-heading"
      >
        <details className="group/phone">
          {/* Its first line is the 36px chip row, so the caret and label boxes are that tall. */}
          <summary className={cardSummaryClass({ className: "group/summary min-h-14 px-4 py-3" })}>
            <SummaryCaret line="h-9" className="group-open/phone:rotate-90" />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <GroupLabel
                as="h2"
                id="offline-heading"
                className="flex min-h-9 items-center group-hover/summary:underline"
              >
                {copy.groupHeading}
              </GroupLabel>
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <ConnectivityStatus
                  offlineLabel={saved ? copy.connectivityOfflineWithCopy : copy.connectivityOffline}
                  copy={{
                    online: copy.connectivityOnline,
                    onlineTitle: copy.connectivityOnlineTitle,
                    offlineTitle: copy.connectivityOfflineTitle,
                  }}
                />
                {pending > 0 ? (
                  <span role="status" className="text-sm font-medium text-foreground">
                    {fill(
                      pluralForm(pending, {
                        one: copy.pendingSummaryOne,
                        other: copy.pendingSummaryOther,
                      }),
                      { count: pending },
                    )}
                  </span>
                ) : null}
                {freshness ? (
                  <OfflineFreshnessPill freshness={freshness}>
                    {freshnessLabel}
                  </OfflineFreshnessPill>
                ) : null}
              </span>
            </span>
          </summary>
          <div className="space-y-5 px-4 pb-4 pt-3">
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,auto)] sm:items-start">
              <div className="min-w-0 max-w-2xl">
                <h3 className="font-semibold">{copy.heading}</h3>
                <p className="mt-1 text-sm leading-6 text-muted">{copy.body}</p>
                {/* The live region stays mounted, so an announcement is heard when one arrives. */}
                <p
                  // mutation-ok: spacing and weight only; the words are the same
                  className={message ? "mt-2 text-sm font-medium" : ""}
                  aria-live="polite"
                >
                  {message}
                </p>
                {saved ? (
                  <p className="mt-1 text-xs text-muted">
                    {fill(copy.savedSummary, {
                      date: formatDateTimeTz(
                        new Date(saved.snapshot.savedAt),
                        locale,
                        payload.shop.timezone,
                      ),
                      pending: String(pending),
                      rejected: String(rejected),
                    })}
                  </p>
                ) : null}
                {holdsMedicalAlerts ? (
                  <LiveDeckWords locale={toDiverLocale(locale)}>
                    {(t) => (
                      <p className="mt-1 text-xs text-muted">
                        {t("manifest.medicalAlertsOnThisPhone")}
                      </p>
                    )}
                  </LiveDeckWords>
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
                  {busy ? copy.refreshingLabel : copy.refreshNowLabel}
                </button>
                {saved ? (
                  // `secondary`: the standby door must not outshout the roll call.
                  <a
                    href={`/offline-manifest?trip=${tripId}`}
                    className={buttonClass({
                      variant: "secondary",
                      size: "boat",
                      className: "w-full",
                    })}
                  >
                    {copy.openOfflineRollCall}
                  </a>
                ) : null}
              </div>
            </div>
            {/* `empty:hidden`: the passed rows often render nothing, and a separator above nothing is a stray rule. */}
            <div className="border-t border-border pt-5 empty:hidden">{children}</div>
          </div>
        </details>
      </section>
    </>
  );
}
