import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { ChoiceRow } from "@/components/ui/form";
import type { DiverMergeRefusal, DiverMergeWarning } from "@/db/people/diver-merge-assess";
import {
  DIVER_MERGE_COUNT_GROUPS,
  type DiverMergeCountGroup,
  type DiverMergePreview,
  type DiverMergeSide,
} from "@/db/people/diver-merge-preview";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { displayStoredPhoneWhole } from "@/lib/people/forgiving-fields";
import { normalizePersonName } from "@/lib/people/person-name";
import { shopPath } from "@/lib/platform/staff-notices";
import { keysOf } from "@/lib/platform/typed-record";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { formatDateTimeTz } from "@/lib/time/format";
import { DiverFormStatus, type DiverNotice } from "../../_components/NoticeBanner";
import { mergeDiverAction } from "../../record-actions";
import { EmailCell, MergeFieldsTable } from "./MergeFieldsTable";

const GROUP_KEYS: Record<DiverMergeCountGroup, StaffMessageKey> = {
  bookings: "divers.mergePreview.groups.bookings",
  releases: "divers.mergePreview.groups.releases",
  cards: "divers.mergePreview.groups.cards",
  orders: "divers.mergePreview.groups.orders",
  notes: "divers.mergePreview.groups.notes",
  messages: "divers.mergePreview.groups.messages",
  reviews: "divers.mergePreview.groups.reviews",
  gear: "divers.mergePreview.groups.gear",
  history: "divers.mergePreview.groups.history",
  media: "divers.mergePreview.groups.media",
  lists: "divers.mergePreview.groups.lists",
};

/** The refusal a staffer reads before the button, in the record's own words. */
const REFUSAL_KEYS: Record<Exclude<DiverMergeRefusal, "booking_conflict">, StaffMessageKey> = {
  not_found: "divers.notices.mergeInvalid",
  not_authorized: "divers.notices.notAuthorizedMerge",
  anonymized: "divers.notices.mergeAnonymized",
  already_merged: "divers.notices.mergeAlreadyMerged",
  already_removed: "divers.notices.mergeAlreadyRemoved",
  staff_record: "divers.notices.mergeStaffRecord",
  record_conflict: "divers.notices.mergeRecordConflict",
  different_people_unacknowledged: "divers.notices.mergeDifferentPeopleUnacknowledged",
  departure_underway: "divers.notices.mergeDepartureUnderway",
  assessment_changed: "divers.notices.mergeAssessmentChanged",
};

/** One line per reason to doubt the pair, in the order the transaction finds them. */
const WARNING_KEYS: Record<
  Exclude<DiverMergeWarning, "releases_under_different_names">,
  StaffMessageKey
> = {
  different_birth_dates: "divers.mergePreview.differentBirthDates",
  birth_date_unknown_on_one_record: "divers.mergePreview.birthDateUnknownOnOneRecord",
  both_hold_cards_or_releases: "divers.mergePreview.bothHoldCardsOrReleases",
  open_medical_hold: "divers.mergePreview.medicalAnswerWaiting",
  declined_clearance: "divers.mergePreview.medicalAnswerDeclined",
};

function moveRowsOf(t: StaffTranslator, source: DiverMergeSide, survivor: DiverMergeSide) {
  const moveRows: { key: string; label: string; source: number; survivor: number }[] = [];
  for (const group of keysOf(DIVER_MERGE_COUNT_GROUPS)) {
    moveRows.push({
      key: group,
      label: t(GROUP_KEYS[group]),
      source: source.counts[group],
      survivor: survivor.counts[group],
    });
    if (group === "releases") {
      moveRows.push({
        key: "medicalAnswers",
        label: t("divers.mergePreview.groups.medicalAnswers"),
        source: source.medicalAnswers,
        survivor: survivor.medicalAnswers,
      });
    }
  }
  return moveRows.filter((row) => row.source > 0 || row.survivor > 0);
}

function MovedCounts({
  source,
  survivor,
  t,
}: {
  source: DiverMergeSide;
  survivor: DiverMergeSide;
  t: StaffTranslator;
}) {
  const shownMoves = moveRowsOf(t, source, survivor);
  if (shownMoves.length === 0) {
    return <p className="text-sm text-muted">{t("divers.mergePreview.nothingToMove")}</p>;
  }
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <thead>
        <tr>
          <th scope="col" className="w-1/2 pb-2 text-start font-normal text-muted">
            <span className="sr-only">{t("divers.mergePreview.movesHeading")}</span>
          </th>
          <th scope="col" className="pb-2 text-end font-normal text-muted">
            {t("divers.mergePreview.mergedAway")}
          </th>
          <th scope="col" className="pb-2 text-end font-normal text-muted">
            {t("divers.mergePreview.kept")}
          </th>
        </tr>
      </thead>
      <tbody>
        {shownMoves.map((row) => (
          <tr key={row.key} className="border-t border-border">
            <th scope="row" className="py-2 text-start font-normal">
              {row.label}
            </th>
            <td className="py-2 text-end font-semibold tabular-nums">{row.source}</td>
            <td className="py-2 text-end tabular-nums text-muted">{row.survivor}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MergeRefusal({
  refusal,
  sharedDepartures,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  refusal: NonNullable<DiverMergePreview["refusal"]>;
  sharedDepartures: DiverMergePreview["sharedDepartures"];
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  if (refusal === "booking_conflict") {
    const departureList = (departures: DiverMergePreview["sharedDepartures"]) => (
      <ul className="mt-2 grid gap-1">
        {departures.map((departure) => (
          <li key={departure.tripId}>
            <Link
              href={shopPath(shopSlug, "trips", departure.tripId)}
              className="font-semibold text-primary hover:underline"
            >
              {departure.title} · {formatDateTimeTz(departure.startsAt, locale, timeZone)}
            </Link>
          </li>
        ))}
      </ul>
    );
    // Two live seats are resolved on the departure.
    const bothLive = sharedDepartures.filter((departure) => !departure.keptSeatOver);
    const keptOver = sharedDepartures.filter((departure) => departure.keptSeatOver);
    return (
      <div className="grid gap-3 text-sm text-danger">
        {bothLive.length > 0 ? (
          <div>
            <p className="font-medium">{t("divers.mergePreview.bookingConflict")}</p>
            {departureList(bothLive)}
          </div>
        ) : null}
        {keptOver.length > 0 ? (
          <div>
            <p className="font-medium">{t("divers.mergePreview.keptSeatCancelled")}</p>
            {departureList(keptOver)}
          </div>
        ) : null}
      </div>
    );
  }
  return <p className="text-sm font-medium text-danger">{t(REFUSAL_KEYS[refusal])}</p>;
}

function DifferentPeopleWarning({
  preview,
  t,
}: {
  preview: DiverMergePreview;
  t: StaffTranslator;
}) {
  return (
    <div className="rounded-panel border border-warning p-4 text-sm">
      <h2 className="font-semibold text-warning-strong">
        {t("divers.mergePreview.differentPeopleHeading")}
      </h2>
      <ul className="mt-2 grid gap-1">
        {preview.warnings.map((warning) => (
          <li key={warning}>
            {warning === "releases_under_different_names"
              ? t("divers.mergePreview.releasesUnderDifferentNames", {
                  names: preview.releaseNames.join(" · "),
                })
              : t(WARNING_KEYS[warning])}
          </li>
        ))}
      </ul>
      <ChoiceRow
        type="checkbox"
        name="acknowledgement"
        value={preview.acknowledgement}
        required
        className="mt-3 font-medium"
      >
        {t("divers.mergePreview.acknowledge")}
      </ChoiceRow>
    </div>
  );
}

/**
 * **Two records, side by side, before they become one.** The record merged away on the left, the
 * record kept on the right; a field the two disagree on is a choice (the kept record's value
 * preselected), a field they agree on or only one holds is shown and carried.
 */
export function MergePreview({
  preview,
  shopSlug,
  locale,
  timeZone,
  t,
  status,
}: {
  preview: DiverMergePreview;
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
  status?: DiverNotice;
}) {
  const { source, survivor } = preview;
  // Two records under one name read as one column twice.
  const namesCollide =
    normalizePersonName(source.fullName) === normalizePersonName(survivor.fullName);
  const detail = (side: DiverMergeSide) =>
    t("divers.mergePreview.recordDetail", {
      date: formatCalendarDate(calendarDateInTimezone(side.createdAt, timeZone), locale),
      count: side.counts.bookings,
    });
  return (
    <form action={mergeDiverAction.bind(null, source.id)} className="space-y-10">
      <input type="hidden" name="survivorId" value={survivor.id} />
      <SectionCard title={t("divers.mergePreview.detailsHeading")}>
        {preview.conflicts.length > 0 && !preview.refusal ? (
          <p className="-mt-2 mb-4 text-sm text-muted">{t("divers.mergePreview.chooseHint")}</p>
        ) : null}
        <MergeFieldsTable
          {...{ preview, locale, timeZone, t }}
          sideDetail={namesCollide ? detail : undefined}
        />
        <p className="mt-4">
          <Link
            href={shopPath(shopSlug, "divers", survivor.id, "merge", source.id)}
            className={buttonClass({ variant: "link", size: "sm", flush: true })}
          >
            {namesCollide
              ? t("divers.mergePreview.swapDistinct", {
                  name: source.fullName,
                  detail: detail(source),
                })
              : t("divers.mergePreview.swap", { name: source.fullName })}
          </Link>
        </p>
      </SectionCard>

      <SectionCard title={t("divers.mergePreview.movesHeading")}>
        <MovedCounts source={source} survivor={survivor} t={t} />
      </SectionCard>

      <section id="merge" className="space-y-4">
        {preview.refusal ? (
          <MergeRefusal
            refusal={preview.refusal}
            sharedDepartures={preview.sharedDepartures}
            shopSlug={shopSlug}
            locale={locale}
            timeZone={timeZone}
            t={t}
          />
        ) : null}
        {!preview.refusal && preview.warnings.length > 0 ? (
          <DifferentPeopleWarning preview={preview} t={t} />
        ) : null}
        {!preview.refusal ? (
          <SurvivorSummary survivor={survivor} detailText={detail(survivor)} t={t} />
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          {preview.refusal ? null : (
            <SubmitButton
              pendingLabel={t("divers.mergePreview.pending")}
              confirmMessage={t("divers.mergePreview.confirm", {
                source: source.fullName,
                kept: survivor.fullName,
              })}
              className={buttonClass({ variant: "danger" })}
            >
              {t("divers.mergePreview.submit", { name: survivor.fullName })}
            </SubmitButton>
          )}
          <DiverFormStatus status={status} />
        </div>
      </section>
    </form>
  );
}

function SurvivorSummary({
  survivor,
  detailText,
  t,
}: {
  survivor: DiverMergeSide;
  detailText: string;
  t: StaffTranslator;
}) {
  return (
    <section aria-label={t("divers.mergePreview.kept")} className="space-y-1 text-base">
      <p className="font-semibold">
        {t("divers.mergePreview.kept")}: {survivor.fullName}
      </p>
      <p className="[overflow-wrap:anywhere]">
        {survivor.email ? (
          <EmailCell value={survivor.email} />
        ) : survivor.phone ? (
          displayStoredPhoneWhole(survivor.phone)
        ) : (
          t("divers.mergePreview.noContact")
        )}
      </p>
      <p className="text-muted">{detailText}</p>
    </section>
  );
}
