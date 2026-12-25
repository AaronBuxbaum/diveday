import type { ReactNode } from "react";
import { AgencyCheckRow } from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckRow";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import type { CountedAboardBlocked } from "@/lib/boarding/roll-call-readiness";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { OpenedGuest } from "./OpenedGuest";
import { RosterRecordBlocked } from "./RosterRecordBlocked";
import type {
  RosterActions,
  RosterArrival,
  RosterRows,
  RosterTrip,
  WaiverControls,
} from "./roster-model";
import { rowHeader } from "./roster-row-header";
import { rowIdentity } from "./roster-row-identity";
import { rowNotices } from "./roster-row-notices";
import { rowOutstanding } from "./roster-row-outstanding";
import { rowReasonList } from "./roster-row-reason-list";
import { type RowReasonLines, rowReasonLines } from "./roster-row-reasons";
import { rowReference } from "./roster-row-reference";
import { type RosterSeat, rosterSeat } from "./roster-seat";
import type { RosterEntry } from "./types";

/** What every row on the ledger reads, built once by `RosterSection`. */
export type RosterRowContext = {
  t: StaffTranslator;
  trip: RosterTrip;
  rows: RosterRows;
  actions: RosterActions;
  arrival: RosterArrival | undefined;
  /**
   * The departure is finished and this ledger is its record: the row says who, never what is left
   * to do.
   */
  record: boolean;
  /** The record's seats counted aboard while blocked (`RosterRecord`). */
  countedAboardBlocked?: ReadonlyMap<string, CountedAboardBlocked>;
  /** Under a seat on that record, the diver's next dive. */
  recordBelow?: ReadonlyMap<string, ReactNode>;
  /**
   * Getting ready only: under a seat readiness clears, its paper pass, for the
   * diver without a phone (the counter's own pass door stays at Check-in).
   */
  readyBelow?: ReadonlyMap<string, ReactNode>;
  /** Depth sentences much of the boat shares, said once in the group band. */
  sharedAdvisoryTexts: ReadonlySet<string>;
  waiverControls: WaiverControls;
  refundEligible: boolean;
  /** Today in the shop's zone — when a paper release recorded here is signed. */
  signedToday: CalendarDate;
  /** One answer for the seat's foot row: the link and the flush of the control after it. */
  offersCreateOrder: boolean;
};

/**
 * The drawn mark a cleared seat wears — the same circle-and-check geometry as `SettledCheck`, so
 * one hand drew every settled mark in the app. Decorative: the group band above the row already
 * says "Ready" in words, which is what lets seven rows stop repeating it (ADR
 * 20260827-the-departure-is-two-working-surfaces; emoji never — decision 5).
 */
function ReadyMark() {
  return <StatusMark variant="success" size="md" />;
}

function seatParts(
  entry: RosterEntry,
  settledRow: boolean,
  context: RosterRowContext,
  folio: boolean,
) {
  // The seat's facts, then each part of the row in the order the row reads:
  // every part sees what the parts before it drew, and nothing after it.
  const seat = rosterSeat(entry, settledRow, context);
  const s1 = { ...seat, ...rowHeader(seat, { omitName: folio }) };
  const s2 = { ...s1, ...rowNotices(s1) };
  const s3 = { ...s2, ...rowReasonLines(s2) };
  const s4 = { ...s3, ...rowIdentity(s3) };
  const s5 = { ...s4, ...rowReasonList(s4) };
  // The training marks are the departure's, read here beside the seat.
  const partyLeadId =
    entry.booking.partyLeadBookingId ??
    (context.rows.roster.some((other) => other.booking.partyLeadBookingId === entry.booking.id)
      ? entry.booking.id
      : null);
  return {
    ...s5,
    ...rowOutstanding(
      {
        ...s5,
        partyLeadId,
        trainingMarks: context.rows.trainingMarks,
        textable: context.rows.textableBookings.has(entry.booking.id),
      },
      { folio },
    ),
  };
}

function placeRemedies(s6: ReturnType<typeof seatParts>) {
  // One remedy per actual reason family, in the open beside that reason.
  let waiverPlaced = false;
  let certificationPlaced = false;
  let courseFormsPlaced = false;
  const reasonLines = s6.reasonLines.map((line) => {
    const blocker = s6.blockerTexts.find((item) => item.text === line.key)?.blocker;
    if (
      !waiverPlaced &&
      s6.waiverControl.action &&
      (line.key === "waiver" ||
        blocker?.code.startsWith("waiver_") ||
        blocker?.code === "guardian_signature_missing")
    ) {
      waiverPlaced = true;
      // Delivery changes the reason text, but must retain the send result's state.
      return { ...line, key: "waiver-remedy", actions: s6.waiverRemedy };
    }
    if (
      !certificationPlaced &&
      blocker &&
      READINESS_BLOCKERS[blocker.code].category === "certification"
    ) {
      certificationPlaced = true;
      return { ...line, actions: s6.certificationRemedy };
    }
    if (!courseFormsPlaced && blocker?.code.startsWith("course_form_") && s6.hasCourseForms) {
      courseFormsPlaced = true;
      return { ...line, actions: s6.courseFormsRemedy };
    }
    return line;
  });
  return { reasonLines, waiverPlaced, courseFormsPlaced };
}

function saysPayment(
  reasonLines: RowReasonLines["reasonLines"],
  blockerTexts: RosterSeat["blockerTexts"],
): boolean {
  return reasonLines.some(
    (line) =>
      line.key === "payment" ||
      blockerTexts.some(
        (item) =>
          item.text === line.key && READINESS_BLOCKERS[item.blocker.code].category === "payment",
      ),
  );
}

function RowSummary({ name, settled, t }: { name: string; settled: boolean; t: StaffTranslator }) {
  return (
    <summary
      aria-label={t("trips.roster.detailsSummaryLabel", { name })}
      className={`absolute top-1 end-2 flex size-11 cursor-pointer list-none items-center justify-center rounded-lg transition-colors [&::-webkit-details-marker]:hidden hover:bg-surface-sunken sm:end-3 ${
        settled ? "text-success" : "text-muted hover:text-foreground"
      }`}
    >
      {settled ? (
        <ReadyMark />
      ) : (
        <DisclosureCaret
          direction="down"
          className="size-4 transition-transform group-open:rotate-180"
        />
      )}
    </summary>
  );
}

function WorkBand({ t, children }: { t: StaffTranslator; children: ReactNode }) {
  return (
    <div className="mb-4 border-b border-border pb-4 [&>*:first-child]:mt-0">
      <p className="mb-2 text-sm font-semibold">{t("trips.roster.informationAndPreparation")}</p>
      {children}
    </div>
  );
}

/**
 * **One seat on the guests ledger** — its name line, its reason lines, and the one panel behind its
 * mark (what the seat still needs, then what is true about it, then notes, then the seat's own
 * actions).
 */
export function RosterRow({
  entry,
  settled: settledRow,
  context,
  folio = false,
}: {
  entry: RosterEntry;
  /** Filed under a settled group ("Ready", "Checked in"): its mark is the drawn check. */
  settled: boolean;
  context: RosterRowContext;
  /** The selected guest's working record keeps every remedy in the open. */
  folio?: boolean;
}) {
  const s6 = seatParts(entry, settledRow, context, folio);
  const { reasonLines, waiverPlaced, courseFormsPlaced } = placeRemedies(s6);
  const s7 = {
    ...s6,
    ...rowReasonList({ ...s6, reasonLines }),
    ...rowReference(s6),
  };
  const {
    booking,
    person,
    t,
    arrival,
    arrivalControl,
    arrivalBelow,
    holdOpen,
    headerLeft,
    headerBadges,
    reEntryNote,
    identityContact,
    identityCheck,
    reasonList,
    outstanding,
    hasWork,
    reference,
    record,
    identityUnconfirmed,
  } = s7;
  const { rows, actions } = context;
  const countedBlocked = context.countedAboardBlocked?.get(booking.id);
  const badgeCluster =
    headerBadges.length > 0 ? (
      <div className="ms-auto flex flex-wrap items-center justify-end gap-2 max-sm:ms-0 max-sm:justify-start">
        {headerBadges}
      </div>
    ) : null;
  const paymentOutstanding = saysPayment(reasonLines, s6.blockerTexts);
  if (folio) {
    return (
      <OpenedGuest
        seat={s6}
        context={context}
        reasonLines={reasonLines}
        chips={s6.minor || s6.birthday || booking.participantType !== "diver" ? headerLeft : null}
        fixes={
          <>
            {!waiverPlaced ? s6.waiverRemedy : null}
            {!courseFormsPlaced && s6.hasCourseForms ? s6.courseFormsRemedy : null}
            {outstanding}
            {!paymentOutstanding ? s6.paymentRemedy : null}
          </>
        }
        identityCheck={identityCheck}
        identityContact={identityContact}
      />
    );
  }
  return (
    <li
      key={booking.id}
      // Today's queue deep-links straight to the diver it is about;
      // scroll-mt keeps the row clear of the sticky shop header.
      id={`booking-${booking.id}`}
      className="relative scroll-mt-24 px-4 py-1 sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pe-11">
        {arrivalControl && s7.blockerTexts.length === 0 ? (
          <>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {headerLeft}
              {badgeCluster}
            </div>
            <div className="shrink-0 self-start">{arrivalControl}</div>
          </>
        ) : (
          <>
            {headerLeft}
            {badgeCluster}
          </>
        )}
      </div>
      {record && countedBlocked ? <RosterRecordBlocked t={t} blocked={countedBlocked} /> : null}
      {record ? null : (
        <>
          {reasonList}
          {arrivalControl && s7.blockerTexts.length > 0 ? (
            <div className="mb-2 flex justify-end">{arrivalControl}</div>
          ) : null}
        </>
      )}
      {/* "Check with SSI", under the reason that says the card is pending
          (H-20261008-cert-check-extension): drawn only with the browser extension, and never on a held
          seat, whose matched diver's details are not yet this seat's. */}
      {record || identityUnconfirmed || !actions.agencyCheckAction ? null : (
        <AgencyCheckRow
          personId={person.id}
          cards={rows.agencyCheckCardsByPerson?.get(person.id) ?? []}
        />
      )}
      {arrival || record ? null : identityContact}
      {record ? null : identityCheck}
      {record ? null : reEntryNote}
      {arrivalBelow}
      <AutoOpenDetails
        openOnHash={[`booking-${booking.id}`, `move-booking-${booking.id}`]}
        open={holdOpen}
        className="group"
      >
        <RowSummary name={person.fullName} settled={settledRow && !arrivalControl} t={t} />
        <div className="mb-3 rounded-lg border border-border bg-surface-sunken/50 p-4 sm:p-5">
          {(hasWork ||
            (!waiverPlaced && s6.waiverControl.action !== null) ||
            (!courseFormsPlaced && s6.hasCourseForms)) &&
          !record ? (
            <WorkBand t={t}>
              {!waiverPlaced ? s6.waiverRemedy : null}
              {!courseFormsPlaced && s6.hasCourseForms ? s6.courseFormsRemedy : null}
              {outstanding}
            </WorkBand>
          ) : null}
          {reference}
        </div>
      </AutoOpenDetails>
    </li>
  );
}
