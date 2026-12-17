import Link from "next/link";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { LedgerGroup, ledgerRowRoomClass } from "@/components/ui/ledger";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { FIGURE_CLASS, ITEM_TITLE_CLASS } from "@/components/ui/typography";
import { CLOSEOUT_STATUS_TONES, type StationClose } from "@/features/day/today";
import {
  CLOSEOUT_STATUS_KEYS,
  closeoutDepartureDetailText,
  planChangeText,
} from "@/i18n/closeout-labels";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { openRollCallActionText } from "@/i18n/today-labels";
import { formatRelativeDay, formatTime } from "@/lib/time/format";
import type { DaySpineContext } from "./DaySpine";
import { FormattedWords } from "./FormattedWords";

/**
 * **A station that has settled** — the evening reading of the shop home's day spine (ADR
 * 20260827-clearwater-surface-language, decision 4, and H-20260827-close-out-remain-own).
 */
export function ClosingStation({
  close,
  headCountClose,
  shopSlug,
  locale,
  timeZone,
  t,
  countedLaterOn,
  notes,
  children,
}: {
  close: StationClose;
  /** Who made the last mark on this trip's roll call, and when. Absent if none was. */
  headCountClose?: { closedAt: Date; closedBy: string } | null;
  shopSlug: string;
  locale: string;
  timeZone: string;
  /** `canPerson(…, "exportIncidentRecord")` — the log door is absent for everyone else. */
  t: StaffTranslator;
  /**
   * A past day only: the closing mark's own shop day, formatted, when it is a
   * later day than the trip's. The sentence then drops its bare time.
   */
  countedLaterOn?: string;
  /** A past day only: what the record adds, one sentence each (`pastDayStationNotes`). */
  notes?: readonly string[];
  /** This departure's recap editor, composed by the spine. */
  children?: React.ReactNode;
}) {
  const tone = CLOSEOUT_STATUS_TONES[close.status];
  const detailInk =
    tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning-strong" : "text-muted";
  const detailTime = formatTime(
    close.status === "not_departed" ? close.startsAt : close.endsAt,
    locale,
    timeZone,
  );
  // The head count closed clean, so the numbers *are* the sentence: how many the day sent out and
  // how many came back, said once. **`sailed`, never `booked`, in every number this sentence
  // prints, and in the test that decides whether to print it at all**.
  const counted = close.status === "all_home" && close.sailed > 0;
  // **Souls, but only where the records support the claim**. A shop whose crew were counted gets
  // the sentence that names both; a shop that has never tapped a crew roll call keeps the
  // diver-only wording it has always had, rather than a line asserting a crew count nobody made.
  const souls = counted && close.crewAccountedFor;
  const soulCounts = {
    divers: close.sailed,
    crew: close.crewSailed,
    back: close.back + close.crewBack,
  };
  const timedClose = countedLaterOn ? null : headCountClose;
  const detail = counted
    ? timedClose
      ? souls
        ? t("shopHome.spine.close.backSoulsBy", {
            ...soulCounts,
            time: formatTime(timedClose.closedAt, locale, timeZone),
          })
        : t("shopHome.spine.close.backBy", {
            back: close.back,
            sailed: close.sailed,
            time: formatTime(timedClose.closedAt, locale, timeZone),
          })
      : souls
        ? t("shopHome.spine.close.backSouls", soulCounts)
        : t("shopHome.spine.close.back", { back: close.back, sailed: close.sailed })
    : closeoutDepartureDetailText(t, close, detailTime);
  const checkpoint = close.diveNumber >= 1 ? `after_dive_${close.diveNumber}` : "departure";
  // A quiet reading the day already contains, rendering nothing when there is no factual answer
  // (ADR 20260904-reef-all-the-way-down, slice 16h).
  const planChanged = planChangeText(t, locale, close.planChanges);

  return (
    // The same panel the live station is (ADR 20260904-reef-all-the-way-down, slice 16a): a settled
    // boat holds its place in the column of times as a card on the bed, not as a gap in a rail.
    <SectionCard as="li" padding="lg" className="device-text-station">
      <p>
        <time
          dateTime={close.startsAt.toISOString()}
          className={`block ${FIGURE_CLASS} leading-none tracking-tight text-muted`}
        >
          <FormattedWords text={formatTime(close.startsAt, locale, timeZone)} />
        </time>
      </p>
      <h3 className={`mt-1.5 ${ITEM_TITLE_CLASS} tracking-tight`}>
        <Link
          href={`/shop/${shopSlug}/trips/${close.tripId}`}
          className={`${tapTargetLinkClass} -mx-2 rounded-lg px-2 transition-colors hover:bg-surface-sunken hover:no-underline`}
        >
          {close.title}
        </Link>
      </h3>
      <p className="mt-1.5 text-sm">
        <SettledCheck
          settled={close.status === "all_home"}
          label={t(CLOSEOUT_STATUS_KEYS[close.status])}
          labelClassName="font-medium"
          className="device-text-station-status"
        >
          <span className={`${detailInk} tabular-nums`}>{detail}</span>
          {counted && countedLaterOn ? (
            <span className="text-muted">
              {t("closeout.pastDay.countedLater", { date: countedLaterOn })}
            </span>
          ) : null}
          {counted && headCountClose ? (
            <span className="text-muted">
              {t("shopHome.spine.close.closedBy", { name: headCountClose.closedBy })}
            </span>
          ) : null}
        </SettledCheck>
      </p>
      {planChanged ? <p className="mt-1 text-sm text-muted">{planChanged}</p> : null}
      {notes?.map((note) => (
        <p key={note} className="mt-1 text-sm text-warning-strong">
          {note}
        </p>
      ))}
      {close.gapReason || close.status === "still_out" ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link
            href={`/shop/${shopSlug}/trips/${close.tripId}/manifest?checkpoint=${checkpoint}`}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {openRollCallActionText(t)}
          </Link>
        </div>
      ) : null}
      {children ? (
        <div className={`mt-3 border-t border-border pt-3 ${ledgerRowRoomClass}`}>{children}</div>
      ) : null}
    </SectionCard>
  );
}

/** The demo's latest finished dusk boat, kept outside today's departures. */
export function LastRollCall({ context }: { context: DaySpineContext }) {
  const { evening, shopSlug, locale, timeZone, now } = context;
  const close = evening?.close.carryover;
  if (!close || !evening) return null;
  const t = staffTranslator(locale);
  return (
    <LedgerGroup
      as="h2"
      label={t("shopHome.spine.lastRollCall", {
        day: formatRelativeDay(close.startsAt, now, locale, timeZone),
      })}
    >
      <ol className="flex flex-col gap-5">
        <ClosingStation
          close={close}
          headCountClose={evening.headCountCloses.get(close.tripId) ?? null}
          shopSlug={shopSlug}
          locale={locale}
          timeZone={timeZone}
          t={t}
        />
      </ol>
    </LedgerGroup>
  );
}
