import Link from "next/link";
import type { ReactNode } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { GroupLabel } from "@/components/ui/group-label";
import { LedgerRow, ledgerRowBoxClass, ledgerRowRoomClass } from "@/components/ui/ledger";
import { WeekPager } from "@/components/ui/week-pager";
import {
  GAP_TONE,
  type GapCover,
  type PlacedGap,
  type PlacedTrip,
  type StaffWeek,
  type WeekShift,
} from "@/features/crew-and-boats/staffing-week";
import { awayDatesText } from "@/i18n/away-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { AvailabilityBlock } from "@/lib/crew-and-boats/crew-requests";
import { formatTimeRangeTz } from "@/lib/time/format";
import { CrewPortrait } from "./CrewPortrait";
import { StaffingDepartureCrew } from "./StaffingDepartureCrew";
import { StaffingPersonalRows } from "./StaffingPersonalRows";
import { StaffingWeekHeader } from "./StaffingWeekHeader";
import { StaffingWeekStrip } from "./StaffingWeekStrip";
import { weekDayFaces } from "./staffing-day-faces";
import type { StaffingWeekLinks } from "./staffing-week-types";

export type { StaffingWeekLinks } from "./staffing-week-types";

import { STAFF_GAP_KEYS } from "./gap-keys";
import { personTotalsLine } from "./person-totals";
import { mobileDepartureGroups } from "./staffing-mobile-groups";
import { ShiftFace } from "./staffing-shift-face";
import { WarningLine } from "./staffing-warning-line";
import { windowOnThisDay } from "./window-on-this-day";

/**
 * Weekly staffing view (ADR 20260827-the-shops-shelves, decision 3): people by day, with shifts,
 * crew, away time and gaps. Warnings and credentials inform but never gate
 * (H-20260825-staff-credentials-renewal-clock).
 */

function tripHref(shopSlug: string, tripId: string) {
  return `/shop/${shopSlug}/trips/${tripId}?view=edit#crew`;
}

/** Offer the action available to this viewer for the gap. */
function gapAct(gap: PlacedGap, canManage: boolean): "assign" | "request" | "none" {
  if (canManage) return "assign";
  return gap.viewerMayRequest ? "request" : "none";
}

/** Keep chip borders consistent so their text aligns within a day column. */
const CHIP_BOX = "flex w-full flex-col rounded-lg border px-2 py-1.5 text-start text-base";

const CHIP_KIND = {
  shift: "gap-px border-transparent",
  crew: "min-h-24 gap-px border-primary/25 bg-primary-tint text-primary",
  away: "gap-px border-dashed border-border bg-surface-sunken text-muted",
  gap: "gap-1 border-transparent bg-surface-sunken",
  loudGap: "gap-1 border-transparent bg-warning-tint",
} as const;

function chipClass(kind: keyof typeof CHIP_KIND) {
  return `${CHIP_BOX} ${CHIP_KIND[kind]}`;
}

/** Hover changes the chip edge, preserving text contrast across schemes. */
const CHIP_HOVER = {
  shift: "hover:border-border-strong",
  crew: "hover:border-primary/50",
} as const;

/** Managers can open a shift chip to see its shop-zoned range and remove it. */
function ShiftChip({
  shift,
  personName,
  dayLabel,
  locale,
  timeZone,
  isPast,
  canManage,
  t,
  deleteShiftAction,
}: {
  shift: WeekShift;
  personName: string;
  dayLabel: string;
  locale: string;
  timeZone: string;
  isPast: boolean;
  canManage: boolean;
  t: StaffTranslator;
  deleteShiftAction: (formData: FormData) => void;
}) {
  const face = <ShiftFace shift={shift} locale={locale} timeZone={timeZone} isPast={isPast} />;
  if (!canManage) return <span className={chipClass("shift")}>{face}</span>;
  return (
    <details className="group/shift w-full">
      <summary
        aria-label={t("staffing.week.shiftAria", { person: personName, day: dayLabel })}
        className={`${chipClass("shift")} cursor-pointer list-none transition-colors [&::-webkit-details-marker]:hidden ${CHIP_HOVER.shift}`}
      >
        {face}
      </summary>
      <div className="mt-1 flex flex-col items-start gap-1 border-s border-transparent ps-2">
        <span className="text-base text-muted tabular-nums">
          {formatTimeRangeTz(shift.startsAt, shift.endsAt, locale, timeZone)}
        </span>
        <form action={deleteShiftAction}>
          <input type="hidden" name="shiftId" value={shift.id} />
          <SubmitButton
            pendingLabel={t("words.busy.removing")}
            className={buttonClass({ variant: "ghost", size: "md", flush: true })}
          >
            {t("staffing.working.remove")}
          </SubmitButton>
        </form>
      </div>
    </details>
  );
}

/** Link a person's crew assignment to the departure details. */
function CrewChip({
  trip,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  trip: PlacedTrip;
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  return (
    <Link
      href={tripHref(shopSlug, trip.tripId)}
      className={`${chipClass("crew")} transition-colors ${CHIP_HOVER.crew}`}
    >
      <span className="sr-only">{t("staffing.week.crewing")}: </span>
      <span className="font-semibold tabular-nums">
        {windowOnThisDay(trip, t, locale, timeZone, "range")}
      </span>
      <span className="font-medium" title={trip.title}>
        {trip.title}
      </span>
      {trip.clashes.map((clash) => (
        <WarningLine key={clash.tripId} size="xs" className="mt-0.5">
          {t("staffing.week.crewClash", { departure: clash.title })}
        </WarningLine>
      ))}
      {trip.awayBlocks.length > 0 ? (
        <WarningLine size="xs" className="mt-0.5">
          {t("staffing.week.awayConflict", { dates: awayDatesText(trip.awayBlocks, locale) })}
        </WarningLine>
      ) : null}
    </Link>
  );
}

/** Away is a quiet fact; an overlapping crew assignment carries the warning. */
function AwayChip({ block, t }: { block: AvailabilityBlock; t: StaffTranslator }) {
  return (
    <span className={chipClass("away")}>
      <span className="font-semibold">{t("staffing.week.away")}</span>
      {block.note ? <span className="font-medium">{block.note}</span> : null}
    </span>
  );
}

/** Show why a departure needs crew and the action available to this viewer. */
function GapChip({
  gap,
  shopSlug,
  locale,
  timeZone,
  t,
  canManage,
  canDecide,
  requestAction,
  decideRequestAction,
}: {
  gap: PlacedGap;
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
  /** Whose act this cell offers — see {@link gapAct}. */
  canManage: boolean;
  canDecide: boolean;
  requestAction: (formData: FormData) => void;
  decideRequestAction: (formData: FormData) => void;
}) {
  const loud = GAP_TONE[gap.gap] === "warning";
  const ink = loud ? "text-warning-strong" : "text-muted";
  const act = gapAct(gap, canManage);
  // In the compact cell, show the departure start to identify the boat.
  const departure = (
    <>
      <span className="tabular-nums">{windowOnThisDay(gap, t, locale, timeZone, "start")}</span>{" "}
      {gap.title}
    </>
  );
  return (
    <div className={chipClass(loud ? "loudGap" : "gap")}>
      {loud ? (
        <WarningLine size="xs">{departure}</WarningLine>
      ) : (
        <span className={`font-semibold ${ink}`}>{departure}</span>
      )}
      <span className={ink}>
        {gap.ratingUnverified
          ? t("today.actionKind.crewRatingUnverified")
          : t(STAFF_GAP_KEYS[gap.gap])}
      </span>
      {gap.ratingLapsed && !gap.ratingUnverified ? (
        <span className={ink}>{t("staffing.week.ratingLapsed")}</span>
      ) : null}
      <GapCoverLines cover={gap.cover} t={t} className={ink} />
      {gap.requests.map((request) => (
        <span key={request.id} className="flex flex-col gap-1 border-t border-border/60 pt-1">
          <span className="font-medium text-muted">
            {request.state === "pending"
              ? t("staffing.week.requested", { person: request.personName })
              : `${request.personName} · ${
                  request.state === "approved"
                    ? t("staffing.week.requestApproved")
                    : t("staffing.week.requestDeclined")
                }`}
          </span>
          {canDecide && request.askWontClose ? (
            <span className="text-warning-strong">{t("staffing.week.requestWontClose")}</span>
          ) : null}
          {canDecide && request.state === "pending" ? (
            <DecideRequestForms
              layout="compact"
              requestId={request.id}
              cover={request.takesPlaceOf}
              t={t}
              decideRequestAction={decideRequestAction}
            />
          ) : null}
        </span>
      ))}
      {act === "none" ? null : (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {act === "assign" ? (
            // Keep the assignment target comfortably tappable.
            <Link
              href={tripHref(shopSlug, gap.tripId)}
              aria-label={t("staffing.week.assignAria", { trip: gap.title })}
              className={buttonClass({ variant: "link", size: "md", flush: true })}
            >
              {t("staffing.week.assign")}
              <DiveDayIcon name="chevron-right" className="size-3.5" />
            </Link>
          ) : (
            // Offer a request only when domain rules allow it.
            <form action={requestAction}>
              <input type="hidden" name="tripId" value={gap.tripId} />
              <SubmitButton
                pendingLabel={t("staffing.week.requesting")}
                ariaLabel={t("staffing.week.requestAria", { trip: gap.title })}
                className={buttonClass({ variant: "link", size: "md", flush: true })}
              >
                {t("staffing.week.request")}
              </SubmitButton>
            </form>
          )}
        </span>
      )}
      {gap.viewerAskWontClose ? (
        <span className="text-warning-strong">{t("staffing.week.askWontClose")}</span>
      ) : null}
    </div>
  );
}

function GapCoverLines({
  cover,
  t,
  className,
}: {
  cover: readonly GapCover[];
  t: StaffTranslator;
  className: string;
}) {
  return cover.map((person) => (
    <span key={person.personId} className={`block ${className}`}>
      {t("staffing.week.cover", { person: person.fullName })}
    </span>
  ));
}

/**
 * Approve and decline for one pending request: two native forms, so neither relies on submitter
 * serialization. The layouts differ only in wrapper and button styling.
 */
function DecideRequestForms({
  layout,
  requestId,
  cover,
  t,
  decideRequestAction,
}: {
  layout: "compact" | "expanded";
  requestId: string;
  cover: GapCover | undefined;
  t: StaffTranslator;
  decideRequestAction: (formData: FormData) => void;
}) {
  const compact = layout === "compact";
  const wrapperClass = compact ? "flex flex-wrap gap-1" : "ms-2 inline-flex gap-2";
  const formClass = compact ? undefined : "inline";
  const approveClass = buttonClass({ variant: compact ? "primary" : "link", size: "sm" });
  const declineClass = buttonClass({ variant: compact ? "ghost" : "link", size: "sm" });
  return (
    <>
      {cover ? (
        <span className="block">{t("staffing.week.requestSwaps", { person: cover.fullName })}</span>
      ) : null}
      <span className={wrapperClass}>
        <form action={decideRequestAction} className={formClass}>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="decision" value="approved" />
          {cover ? <input type="hidden" name="coverPersonId" value={cover.personId} /> : null}
          <SubmitButton pendingLabel={t("words.busy.saving")} className={approveClass}>
            {t("staffing.week.approve")}
          </SubmitButton>
        </form>
        <form action={decideRequestAction} className={formClass}>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="decision" value="declined" />
          <SubmitButton pendingLabel={t("words.busy.saving")} className={declineClass}>
            {t("staffing.week.decline")}
          </SubmitButton>
        </form>
      </span>
    </>
  );
}

const GRID_CLASS = "grid grid-cols-[9rem_repeat(7,minmax(0,1fr))]";

/** Shared grid classes keep the live week aligned with its loading skeleton. */
/**
 * The grid's name cell: the person, their roles, and their week in one figure,
 * the last only when they work at all.
 */
export function PersonFace({
  person,
  totals,
  print = false,
}: {
  person: { name: string; roles: readonly string[]; photoUrl?: string | null };
  totals: string | undefined;
  print?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      {!print ? <CrewPortrait person={person} /> : null}
      <div className="min-w-0">
        <p className="break-words text-base font-semibold">{person.name}</p>
        {person.roles.length > 0 ? (
          <p className="text-xs text-muted">{person.roles.join(" · ")}</p>
        ) : null}
        {totals ? <p className="text-xs text-muted tabular-nums">{totals}</p> : null}
      </div>
    </div>
  );
}

export const WEEK_GRID = {
  row: `${GRID_CLASS} ${ledgerRowBoxClass}`,
  personHead: "pe-2 py-2.5",
  dayHead: "border-s border-border px-1.5 py-2.5",
  person: "pe-2 py-3",
  day: "flex min-h-20 flex-col items-start gap-1 border-s border-border px-1.5 py-2",
  // One person on screen: room to read their own week at a glance.
  dayTall: "flex min-h-32 flex-col items-start gap-1 border-s border-border px-1.5 py-2",
  shiftChip: chipClass("shift"),
} as const;

/** Closing rule for actions below the week and its loading skeleton. */
export const weekTailRowClass = `${ledgerRowRoomClass} border-b border-border`;

function weekByDay(week: StaffWeek, dayFaces: ReturnType<typeof weekDayFaces>) {
  return dayFaces.map((day, index) => {
    const rows = week.people.flatMap((person) => {
      const cell = person.days[index];
      return cell && (cell.shifts.length > 0 || cell.crewing.length > 0 || cell.away.length > 0)
        ? [{ person, cell }]
        : [];
    });
    const gaps = week.gapDays[index]?.gaps ?? [];
    const count = (pick: (cell: (typeof rows)[number]["cell"]) => number) =>
      rows.reduce((sum, { cell }) => sum + pick(cell), 0);
    return {
      day,
      rows,
      gaps,
      departures: mobileDepartureGroups(week.people, index, gaps),
      strip: {
        ...day,
        shifts: count((cell) => cell.shifts.length),
        crewing: count((cell) => cell.crewing.length),
        away: count((cell) => cell.away.length),
        gaps: gaps.length,
      },
    };
  });
}

function WeekGrid({
  week,
  dayFaces,
  locale,
  timeZone,
  shopSlug,
  deleteShiftAction,
  canManage,
  canDecide,
  requestAction,
  decideRequestAction,
  t,
}: {
  week: StaffWeek;
  dayFaces: ReturnType<typeof weekDayFaces>;
  locale: string;
  timeZone: string;
  shopSlug: string;
  deleteShiftAction: (formData: FormData) => void;
  canManage: boolean;
  canDecide: boolean;
  requestAction: (formData: FormData) => void;
  decideRequestAction: (formData: FormData) => void;
  t: StaffTranslator;
}) {
  return (
    <table className="mt-4 hidden w-full xl:block">
      <StaffingWeekHeader days={dayFaces} t={t} grid={WEEK_GRID} />

      <tbody className="block">
        {week.hasGaps ? (
          <tr className={WEEK_GRID.row}>
            <th scope="row" className={`${WEEK_GRID.person} text-start font-normal`}>
              <p className="text-sm font-semibold text-muted">{t("staffing.week.needsCrew")}</p>
            </th>
            {week.gapDays.map((cell) => (
              <td key={cell.date} className={WEEK_GRID.day}>
                {cell.gaps.map((gap) => (
                  <GapChip
                    key={gap.tripId}
                    gap={gap}
                    shopSlug={shopSlug}
                    locale={locale}
                    timeZone={timeZone}
                    t={t}
                    canManage={canManage}
                    canDecide={canDecide}
                    requestAction={requestAction}
                    decideRequestAction={decideRequestAction}
                  />
                ))}
              </td>
            ))}
          </tr>
        ) : null}
        {week.people.map((person) => (
          <tr key={person.personId} className={WEEK_GRID.row}>
            <th scope="row" className={`${WEEK_GRID.person} text-start font-normal`}>
              <PersonFace person={person} totals={personTotalsLine(person, t)} />
            </th>
            {person.days.map((cell, index) => {
              const day = week.days[index];
              return (
                <td
                  key={cell.date}
                  className={week.people.length === 1 ? WEEK_GRID.dayTall : WEEK_GRID.day}
                >
                  {cell.shifts.map((shift) => (
                    <ShiftChip
                      key={shift.id}
                      shift={shift}
                      personName={person.name}
                      dayLabel={dayFaces[index]?.label ?? cell.date}
                      locale={locale}
                      timeZone={timeZone}
                      isPast={day?.isPast ?? false}
                      canManage={canManage}
                      t={t}
                      deleteShiftAction={deleteShiftAction}
                    />
                  ))}
                  {cell.crewing.map((trip) => (
                    <CrewChip
                      key={trip.tripId}
                      trip={trip}
                      shopSlug={shopSlug}
                      locale={locale}
                      timeZone={timeZone}
                      t={t}
                    />
                  ))}
                  {cell.away.map((block) => (
                    <AwayChip key={block.id} block={block} t={t} />
                  ))}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DepartureGapDetail({
  gap,
  canManage,
  canDecide,
  requestAction,
  decideRequestAction,
  t,
}: {
  gap: StaffWeek["gapDays"][number]["gaps"][number];
  canManage: boolean;
  canDecide: boolean;
  requestAction: (formData: FormData) => void;
  decideRequestAction: (formData: FormData) => void;
  t: StaffTranslator;
}) {
  return (
    <>
      <p
        className={`text-base font-medium ${
          GAP_TONE[gap.gap] === "warning" ? "text-warning-strong" : "text-muted"
        }`}
      >
        {gap.ratingUnverified
          ? t("today.actionKind.crewRatingUnverified")
          : t(STAFF_GAP_KEYS[gap.gap])}
      </p>
      {gap.ratingLapsed && !gap.ratingUnverified ? (
        <p
          className={`text-base ${
            GAP_TONE[gap.gap] === "warning" ? "text-warning-strong" : "text-muted"
          }`}
        >
          {t("staffing.week.ratingLapsed")}
        </p>
      ) : null}
      <GapCoverLines cover={gap.cover} t={t} className="text-base text-warning-strong" />
      {gap.requests.map((request) => (
        <div key={request.id} className="mt-1 text-base text-muted">
          {request.state === "pending"
            ? t("staffing.week.requested", { person: request.personName })
            : `${request.personName} · ${
                request.state === "approved"
                  ? t("staffing.week.requestApproved")
                  : t("staffing.week.requestDeclined")
              }`}
          {canDecide && request.askWontClose ? (
            <span className="block text-warning-strong">{t("staffing.week.requestWontClose")}</span>
          ) : null}
          {canDecide && request.state === "pending" ? (
            <DecideRequestForms
              layout="expanded"
              requestId={request.id}
              cover={request.takesPlaceOf}
              t={t}
              decideRequestAction={decideRequestAction}
            />
          ) : null}
        </div>
      ))}
      {gapAct(gap, canManage) === "request" ? (
        <form action={requestAction} className="mt-1">
          <input type="hidden" name="tripId" value={gap.tripId} />
          <SubmitButton
            pendingLabel={t("staffing.week.requesting")}
            ariaLabel={t("staffing.week.requestAria", { trip: gap.title })}
            className={buttonClass({ variant: "link", size: "sm" })}
          >
            {t("staffing.week.request")}
          </SubmitButton>
        </form>
      ) : null}
      {gap.viewerAskWontClose ? (
        <p className="mt-1 text-base text-warning-strong">{t("staffing.week.askWontClose")}</p>
      ) : null}
    </>
  );
}

function OpenDay({
  openDay: { day, rows, departures },
  t,
  locale,
  timeZone,
  shopSlug,
  canManage,
  canDecide,
  deleteShiftAction,
  requestAction,
  decideRequestAction,
}: {
  openDay: ReturnType<typeof weekByDay>[number];
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  shopSlug: string;
  canManage: boolean;
  canDecide: boolean;
  deleteShiftAction: (formData: FormData) => void;
  requestAction: (formData: FormData) => void;
  decideRequestAction: (formData: FormData) => void;
}) {
  return (
    <div className="mt-6 first:mt-0">
      <GroupLabel as="h2" tone={day.isToday ? "primary" : "muted"}>
        {day.label}
        {day.isToday ? ` · ${t("staffing.week.today")}` : ""}
      </GroupLabel>
      <ul className="mt-2">
        {departures.map(({ key, trip, gap, crew }) => (
          <LedgerRow
            key={key}
            kind={gap ? { word: t("staffing.week.needsCrew"), tone: GAP_TONE[gap.gap] } : undefined}
            stacked
            // Keep mobile gap actions in parity with the desktop grid.
            trailing={
              gap && gapAct(gap, canManage) === "assign" ? (
                <Link
                  href={tripHref(shopSlug, gap.tripId)}
                  aria-label={t("staffing.week.assignAria", { trip: gap.title })}
                  className={buttonClass({ variant: "link", size: "md" })}
                >
                  {t("staffing.week.assign")}
                </Link>
              ) : null
            }
          >
            <Link
              href={tripHref(shopSlug, trip.tripId)}
              className="flex min-h-11 flex-col justify-center text-base font-medium text-primary hover:underline"
            >
              <span className="sr-only">{t("staffing.week.crewing")}: </span>
              <span className="tabular-nums">
                {windowOnThisDay(trip, t, locale, timeZone, "range")}{" "}
              </span>
              <span>{trip.title}</span>
            </Link>
            {gap ? (
              <DepartureGapDetail
                gap={gap}
                canManage={canManage}
                canDecide={canDecide}
                requestAction={requestAction}
                decideRequestAction={decideRequestAction}
                t={t}
              />
            ) : null}
            <StaffingDepartureCrew
              crew={crew}
              href={tripHref(shopSlug, trip.tripId)}
              t={t}
              locale={locale}
            />
          </LedgerRow>
        ))}
        <StaffingPersonalRows
          rows={rows}
          day={day}
          t={t}
          canManage={canManage}
          locale={locale}
          timeZone={timeZone}
          deleteShiftAction={deleteShiftAction}
        />
      </ul>
    </div>
  );
}

export function StaffingWeek({
  week,
  t,
  links,
  locale,
  timeZone,
  shopSlug,
  canManage,
  canDecide,
  deleteShiftAction,
  requestAction,
  decideRequestAction,
  dayParam,
  picker,
}: {
  week: StaffWeek;
  t: StaffTranslator;
  links: StaffingWeekLinks;
  locale: string;
  timeZone: string;
  shopSlug: string;
  canManage: boolean;
  /** Whether this reader may answer a crew member's request. */
  canDecide: boolean;
  deleteShiftAction: (formData: FormData) => void;
  requestAction: (formData: FormData) => void;
  decideRequestAction: (formData: FormData) => void;
  /** The raw `?day=`: the day opened under the phone calendar. */
  dayParam: string | undefined;
  /** The person scope control, on the pager's row so the week selector sits where every tab's does. */
  picker?: ReactNode;
}) {
  // Preserve calendar-day labels; shift instants are formatted in shop time.
  const dayFaces = weekDayFaces(week.days, locale);
  // Below desktop the week is a calendar strip with one day opened under it.
  const perDay = weekByDay(week, dayFaces);
  const open =
    perDay.find(({ day }) => day.date === dayParam) ??
    perDay.find(({ day }) => day.isToday) ??
    perDay.find(({ rows, gaps }) => rows.length > 0 || gaps.length > 0) ??
    perDay[0];
  const listDays = open && (open.rows.length > 0 || open.gaps.length > 0) ? [open] : [];
  const weekIsEmpty = perDay.every(({ rows, gaps }) => rows.length === 0 && gaps.length === 0);

  return (
    <section aria-label={t("staffing.week.ariaLabel")}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <WeekPager
          rangeLabel={links.rangeLabel}
          previousHref={links.previousHref}
          nextHref={links.nextHref}
          thisWeekHref={links.thisWeekHref}
          words={{
            previous: t("staffing.week.previous"),
            next: t("staffing.week.next"),
            thisWeek: t("staffing.week.thisWeek"),
          }}
        />
        {picker}
      </div>

      <WeekGrid
        week={week}
        dayFaces={dayFaces}
        t={t}
        locale={locale}
        timeZone={timeZone}
        shopSlug={shopSlug}
        canManage={canManage}
        canDecide={canDecide}
        deleteShiftAction={deleteShiftAction}
        requestAction={requestAction}
        decideRequestAction={decideRequestAction}
      />

      {/* Mobile presents the same work and actions as a day list; empty days
          are omitted, while away-only days remain visible (ADR
          20260902-crew-requests-and-blackouts). */}
      <StaffingWeekStrip
        days={perDay.map(({ strip }) => strip)}
        selected={open?.day.date ?? ""}
        hrefPrefix={links.dayHrefPrefix}
        t={t}
      />
      <div className="mt-6 xl:hidden">
        {listDays.map((openDay) => (
          <OpenDay
            key={openDay.day.date}
            openDay={openDay}
            t={t}
            locale={locale}
            timeZone={timeZone}
            shopSlug={shopSlug}
            canManage={canManage}
            canDecide={canDecide}
            deleteShiftAction={deleteShiftAction}
            requestAction={requestAction}
            decideRequestAction={decideRequestAction}
          />
        ))}
        {listDays.length === 0 ? (
          <LedgerRow as="div">
            <p className="text-base text-muted">
              {weekIsEmpty ? t("staffing.week.empty") : t("staffing.week.emptyDay")}
            </p>
          </LedgerRow>
        ) : null}
      </div>
    </section>
  );
}
