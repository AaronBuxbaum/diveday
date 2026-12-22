"use client";

import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { textareaClassFor } from "@/components/ui/form";
import { StatusMark, type StatusMarkVariant } from "@/components/ui/StatusMark";
import type { DiscardedOfflineRecord } from "@/features/boarding/offline";
import { matchLocale } from "@/i18n/negotiate";
import {
  type OfflineManifestTranslator,
  offlineManifestTranslator,
} from "@/i18n/offline-manifest-messages";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "@/i18n/settings";
import { ROLL_CALL_NOTE_MAX } from "@/lib/boarding/manifests";
import {
  OFFLINE_MANIFEST_SIGN_IN_PATH,
  type OfflineRollCallResult,
  offlineManifestAge,
} from "@/lib/boarding/offline-manifests";
import { cachedFormatter, cachedListFormat } from "@/lib/time/intl-cache";
import type { LivePerson } from "./controls";
import { OFFLINE_NOTICE_CLASS } from "./offline-notice";
import type { OfflineStatement } from "./queue-roll-call";

/** The dock target, from the same `buttonClass` the live roll-call buttons use. */
export const OFFLINE_BOAT_TARGET_CLASS = buttonClass({
  variant: "bare",
  size: "boat",
  busy: true,
  className: "w-full sm:w-auto",
});

/**
 * A buddy team's names with a no-break space inside each, so a line never splits one person in two.
 * An overlong name still breaks anywhere (`BUDDY_NAMES_WRAP`) rather than being clipped.
 */
export function buddyNamesList(locale: string, names: readonly string[]): string {
  return cachedListFormat(locale, { type: "conjunction" }).format(
    names.map((name) => name.replace(/ /g, "\u00a0")),
  );
}

export const BUDDY_NAMES_WRAP = "wrap-anywhere";

/** One diver's roll-call row id, minted only here: the row carries it and the missing-divers grid jumps to it. */
export function offlineRollCallRowId(bookingId: string): string {
  return `offline-roll-call-${bookingId}`;
}

/** One shape for both disclosures under a name: a 44px muted line with its own caret. */
export const OFFLINE_DISCLOSURE_SUMMARY_CLASS =
  "group/summary -mx-2 flex min-h-11 w-fit cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-base font-medium text-muted select-none transition-colors hover:bg-surface-sunken/70 hover:text-primary focus-visible:focus-ring-inset [&::-webkit-details-marker]:hidden";

export function OfflineStatusLabel({
  variant,
  children,
}: {
  variant: StatusMarkVariant;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusMark variant={variant} />
      <span>{children}</span>
    </span>
  );
}

/** The device's own language: this renders from an IndexedDB snapshot with no request to negotiate from. */
export function deviceLocale(): string | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.language;
}

/** `numeric: "always"`: a copy whose age is the reason not to trust it has to say a number. */
export function relativeAge(savedAt: Date): string {
  const { unit, value } = offlineManifestAge(savedAt);
  return cachedFormatter("rel", Intl.RelativeTimeFormat, deviceLocale(), {
    numeric: "always",
  }).format(-value, unit);
}

/**
 * Called in this client module, not passed across the RSC boundary: this view has no server parent
 * request. Three namespaces, not the whole staff bundle (`@/i18n/offline-manifest-messages`).
 */
export function translatorForThisDevice() {
  const requested = deviceLocale();
  const resolved: DiverLocale = requested
    ? // mutation-ok: matchLocale reads only the tag, and returns a locale or null, so the weight and `||` change nothing
      (matchLocale([{ tag: requested, quality: 1 }]) ?? DEFAULT_DIVER_LOCALE)
    : DEFAULT_DIVER_LOCALE;
  return { t: offlineManifestTranslator(resolved), locale: resolved };
}

/**
 * What happened to a diver who did not come back (ADR 20260828-a-missing-diver-gets-a-sentence).
 * After a dive only: at the dock `not_boarded` means "never left".
 */
export function RollCallNote({
  subjectId,
  label,
  value,
  onChange,
}: {
  subjectId: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <p className="w-full">
      <label htmlFor={`offline-roll-call-note-${subjectId}`} className="sr-only">
        {label}
      </label>
      <textarea
        id={`offline-roll-call-note-${subjectId}`}
        rows={2}
        maxLength={ROLL_CALL_NOTE_MAX}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${textareaClassFor(2)} text-base`}
      />
    </p>
  );
}

export function takesBack(
  state: OfflineRollCallResult | undefined,
  live?: LivePerson,
): OfflineStatement | null {
  if (state?.local && state.clientEventId)
    return { status: "cleared", retractsClientEventId: state.clientEventId };
  return state && live?.eventId ? { status: "cleared", retractsEventId: live.eventId } : null;
}

/**
 * What re-tapping a control showing the current reading queues: a retraction naming its event only when
 * the reading is `local` (this device queued it) and carries a `clientEventId`
 * (ADR 20260815-an-offline-retraction-names-its-target); otherwise a fresh statement. Never a bare `cleared`.
 */
export function reTap(
  state: OfflineRollCallResult | undefined,
  active: boolean,
  otherwise: "boarded" | "not_boarded",
  live?: LivePerson,
): OfflineStatement {
  return (active && takesBack(state, live)) || { status: otherwise };
}

/** The staff session ended: no retry sends roll call until someone signs in. */
export function SignInToSendNotice({
  t,
  pending,
}: {
  t: OfflineManifestTranslator;
  pending: number;
}) {
  if (pending === 0) return null;
  return (
    <section className={`mb-4 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning-tint`}>
      <p className="font-semibold">
        {t("shared.offlineManifest.signIn.prompt", { count: pending })}
      </p>
      <a
        href={OFFLINE_MANIFEST_SIGN_IN_PATH}
        className={buttonClass({ variant: "primary", size: "sm", className: "mt-3" })}
      >
        {t("shared.offlineManifest.signIn.action")}
      </a>
    </section>
  );
}

/**
 * Unsynced roll call this device threw away at the retention ceiling (`OFFLINE_MANIFEST_PENDING_GRACE_MS`),
 * said wherever a human next looks. Names the shop and trip, never a diver. Dismissed only by hand.
 */
export function DiscardedRecordsNotice({
  t,
  records,
  onAcknowledge,
}: {
  t: OfflineManifestTranslator;
  records: DiscardedOfflineRecord[];
  onAcknowledge: () => void;
}) {
  if (records.length === 0) return null;
  return (
    <section role="alert" className={`mb-4 ${OFFLINE_NOTICE_CLASS} border-danger/40 bg-danger/10`}>
      <p className="font-bold text-danger">{t("shared.offlineManifest.discarded.heading")}</p>
      <p className="mt-1">{t("shared.offlineManifest.discarded.body")}</p>
      <ul className="mt-2 space-y-1 text-sm font-semibold">
        {records.map((record) => (
          <li key={`${record.tripId}:${record.discardedAt}`}>
            {t("shared.offlineManifest.discarded.item", {
              shop: record.shopName,
              trip: record.tripTitle,
              count: record.pendingEvents,
            })}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onAcknowledge}
        className={buttonClass({ variant: "secondary", size: "sm", className: "mt-3" })}
      >
        {t("shared.offlineManifest.discarded.acknowledge")}
      </button>
    </section>
  );
}
