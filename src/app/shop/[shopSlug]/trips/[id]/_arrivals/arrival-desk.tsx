import type { ReactNode } from "react";
import { openBoardingObservationsByTrip } from "@/db/boarding/boarding-observations";
import { listCertificationSummaries } from "@/db/certifications/self-declared-cards";
import type { AppDb } from "@/db/client";
import { welcomeCueInputsByBooking } from "@/db/day/welcome-cues";
import {
  type CheckInQueueRow,
  counterIsClear,
  counterTally,
  isTurnedAwayAtCounter,
  listCheckInQueue,
} from "@/features/boarding/check-in";
import { noShowSalvage } from "@/features/boarding/no-show";
import { partyLeadBookingIds } from "@/features/boarding/turn-away";
import { foundItemsText, openLostItemsByPerson } from "@/features/day/lost-items";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  welcomeCueText,
  welcomeDockLine,
  welcomeDockLineUnchecked,
} from "@/i18n/welcome-cue-labels";
import { isNoShowAtCounter } from "@/lib/boarding/check-in";
import { welcomeCueFor } from "@/lib/day/welcome-cue";
import { formatTime } from "@/lib/time/format";
import { arrivalsWindow } from "@/lib/trips/departure-clock";
import type { RosterArrival } from "../_components/RosterSection";
import type { ArrivalAct } from "../_components/roster-model";
import { CounterInstrument } from "./CounterInstrument";
import { type DeskReading, type ReleasedSeats, seatAtDesk } from "./seat-at-desk";

/** What the Trip page adds while a departure's arrivals are open. */
export type ArrivalDesk = {
  /** The count, the taps and the groups the roster draws (`RosterSection`'s `arrival`). */
  arrival: RosterArrival;
};

/**
 * Whether a departure's arrivals are open now: scheduled, and inside the counter's window
 * (`arrivalsWindow`).
 */
function deskIsOpen(trip: { status: string; startsAt: Date }, now: Date): boolean {
  const window = arrivalsWindow(now);
  return trip.status === "scheduled" && trip.startsAt >= window.from && trip.startsAt <= window.to;
}

/** Seats the desk already said are here, still waiting on the boat. */
async function observedSeatIds(db: AppDb, shopId: string, tripId: string): Promise<Set<string>> {
  const observations = await openBoardingObservationsByTrip(db, shopId, [tripId]);
  return new Set((observations.get(tripId) ?? []).map((row) => row.bookingId));
}

async function readReleasedSeats(
  db: AppDb,
  shopId: string,
  { tripId, now }: DeskReading,
  rows: readonly CheckInQueueRow[],
): Promise<Omit<ReleasedSeats, "observedHere">> {
  const salvage = await noShowSalvage(db, {
    shopId,
    tripId,
    personIds: rows.filter(isNoShowAtCounter).map((row) => row.personId),
    now,
  });
  const partyLeads = await partyLeadBookingIds(
    db,
    shopId,
    rows.filter(isTurnedAwayAtCounter).map((row) => row.bookingId),
  );
  return { salvage, partyLeads };
}

/**
 * **The welcome word, at the counter**, by booking id: the same consented cue the manifest wears
 * under a name and Today's "Say hello" row names. `welcomeCueFor` answers nothing without the
 * diver's own consent stamp, and nothing an hour after the boat is home.
 *
 * Under a first-timer's cue, the dock line: the name to say and the card they hold, from one
 * certification read for only the consented first-timers on this boat.
 */
async function welcomeLines(
  db: AppDb,
  shopId: string,
  { now, locale, t }: DeskReading,
  rows: readonly CheckInQueueRow[],
  welcomeInputs: Awaited<ReturnType<typeof welcomeCueInputsByBooking>>,
) {
  const cued = rows.flatMap((row) => {
    if (row.bookingStatus === "no_show") return [];
    const inputs = welcomeInputs.get(row.bookingId);
    const cue = inputs ? welcomeCueFor({ ...inputs, tripEndsAt: row.endsAt, now }) : null;
    return inputs && cue ? [{ row, cue, hello: inputs.hello }] : [];
  });
  const cards = await listCertificationSummaries(
    db,
    shopId,
    cued.filter(({ cue }) => cue.kind === "first_trip").map(({ row }) => row.personId),
  );
  return new Map<string, ReactNode>(
    cued.map(({ row, cue, hello }) => [
      row.bookingId,
      <WelcomeLine
        key="welcome"
        cue={cue}
        personName={row.personName}
        certification={cards.get(row.personId) ?? null}
        hello={hello}
        locale={locale}
        t={t}
      />,
    ]),
  );
}

function WelcomeLine({
  cue,
  personName,
  certification,
  hello,
  locale,
  t,
}: {
  cue: NonNullable<ReturnType<typeof welcomeCueFor>>;
  personName: string;
  certification: Parameters<typeof welcomeDockLine>[1]["certification"];
  hello: Parameters<typeof welcomeDockLine>[1]["hello"];
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <div className="mt-1 text-sm text-muted">
      <p>{welcomeCueText(t, cue, locale)}</p>
      {cue.kind === "first_trip" ? (
        // A card nobody has verified wears the warning tone the phrase
        // wears everywhere else (`certificationSummaryUnchecked`).
        <p className={welcomeDockLineUnchecked(certification) ? "text-warning-strong" : undefined}>
          {welcomeDockLine(t, {
            personName,
            certification,
            hello,
          })}
        </p>
      ) : null}
    </div>
  );
}

function LateLine({ at, desk }: { at: Date; desk: DeskReading }) {
  return (
    <p className="mt-1 text-sm font-medium text-warning-strong">
      {desk.t("checkIn.row.runningLate", { time: formatTime(at, desk.locale, desk.timeZone) })}
    </p>
  );
}

/**
 * **The desk, composed for the Trip page**: what the roster does not already have — the count, the
 * check-in tap and its undo, "Not here", the released seat's next step and the paper pass.
 */
export async function buildArrivalDesk({
  db,
  shopId,
  trip,
  ...desk
}: {
  db: AppDb;
  shopId: string;
  trip: { status: string; startsAt: Date };
} & DeskReading): Promise<ArrivalDesk | null> {
  const { tripId, now, t } = desk;
  if (!deskIsOpen(trip, now)) return null;
  const [rows, welcomeInputs, observedHere] = await Promise.all([
    listCheckInQueue(db, shopId, { now, tripId }),
    welcomeCueInputsByBooking(db, shopId, tripId, now),
    observedSeatIds(db, shopId, tripId),
  ]);
  const released = { observedHere, ...(await readReleasedSeats(db, shopId, desk, rows)) };
  const welcome = await welcomeLines(db, shopId, desk, rows, welcomeInputs);
  // **Something of theirs is in lost and found**: the crew wrote it down against their seat on an
  // earlier boat, and today they are at the counter.
  const found = await openLostItemsByPerson(
    db,
    shopId,
    rows.map((row) => row.personId),
  );

  const controls = new Map<string, ReactNode>();
  const below = new Map<string, ReactNode>();
  const acts = new Map<string, ArrivalAct[]>();
  for (const row of rows) {
    const seat = seatAtDesk(row, desk, released);
    if (seat.control) controls.set(row.bookingId, seat.control);
    if (seat.acts?.length) acts.set(row.bookingId, seat.acts);
    const items = found.get(row.personId) ?? [];
    const hello = welcome.get(row.bookingId);
    if (!hello && !row.runningLateAt && !seat.below && items.length === 0) continue;
    below.set(
      row.bookingId,
      <>
        {hello}
        {row.runningLateAt ? <LateLine at={row.runningLateAt} desk={desk} /> : null}
        {seat.below}
        {items.length > 0 ? (
          <p className="mt-1 text-sm" data-testid="found-item-line">
            {foundItemsText(t, items)}
          </p>
        ) : null}
      </>,
    );
  }

  // **The bar** reads off one tally (`src/lib/boarding/check-in.ts`), so nobody has to subtract.
  const { here, expected, cantBoard } = counterTally(rows);
  const instrument =
    rows.length > 0
      ? (deskWorkOpen: boolean) => (
          <CounterInstrument
            here={here}
            expected={expected}
            cantBoard={cantBoard}
            cleared={counterIsClear(rows) && !deskWorkOpen}
            clearedLabel={t("checkIn.clearedTitle")}
          />
        )
      : undefined;

  const boarded = new Set(rows.filter((row) => row.boarded).map((row) => row.bookingId));

  return { arrival: { instrument, controls, below, acts, boarded } };
}
