import { randomUUID } from "node:crypto";
import Link from "next/link";
import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { type CheckInQueueRow, isTurnedAwayAtCounter } from "@/features/boarding/check-in";
import { presenceText } from "@/i18n/presence-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { noShowClaim, noShowGate, type SalvageOffer } from "@/lib/boarding/no-show";
import { turnAwayOffer } from "@/lib/boarding/turn-away";
import { paperPassPath } from "@/lib/platform/print-sheets";
import { formatWeekdayTime } from "@/lib/time/format";
import { GuestActionDismiss } from "../_components/guest-actions";
import type { ArrivalAct } from "../_components/roster-model";
import { ArrivalTap } from "./ArrivalTap";
import {
  checkInAction,
  markNoShowAction,
  offerAnotherDayAction,
  turnAwayAction,
  undoCheckInAction,
  undoNoShowAction,
} from "./actions";
import { NoShowConfirm, NoShowSalvage } from "./NoShowScript";
import { RowActionForm } from "./RowActionForm";
import { TurnAwayForm } from "./TurnAwayForm";

export type DeskReading = {
  shopSlug: string;
  tripId: string;
  now: Date;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
};

export type ReleasedSeats = {
  /** Seats the desk already said are here, still waiting on the boat. */
  observedHere: ReadonlySet<string>;
  salvage: ReadonlyMap<string, SalvageOffer>;
  partyLeads: ReadonlySet<string>;
};

type SeatAtDesk = { control?: ReactNode; acts?: ArrivalAct[]; below?: ReactNode };

export function seatAtDesk(
  row: CheckInQueueRow,
  desk: DeskReading,
  released: ReleasedSeats,
): SeatAtDesk {
  if (row.bookingStatus === "no_show") return releasedSeat(row, desk, released);
  return row.checkedIn ? arrivedSeat(row, desk) : expectedSeat(row, desk);
}

/**
 * **The released seat, and what to do with it.** The group says "Not here"; the row's one act
 * is walking it back for the diver who turns up as the lines come off.
 */
function releasedSeat(
  row: CheckInQueueRow,
  desk: DeskReading,
  { observedHere, salvage, partyLeads }: ReleasedSeats,
): SeatAtDesk {
  const { shopSlug, tripId, now, locale, timeZone, t } = desk;
  // A diver the desk turned away was seen ashore: from the boat's start
  // their seat neither comes back nor moves (`undoBookingNoShow`'s
  // `turned_away_departed`, `moveBooking`'s `departed`).
  const turnedAwayAfterStart = row.turnedAwayAt !== null && now.getTime() >= row.startsAt.getTime();
  const turnedAway = isTurnedAwayAtCounter(row);
  const offer = salvage.get(row.personId);
  return {
    control: releasedSeatControl({
      row,
      observedHere,
      turnedAwayAfterStart,
      undoNoShow: undoNoShowAction.bind(null, tripId),
      t,
    }),
    below:
      turnedAway || offer ? (
        <>
          {/* **Turned away says so, in its own words** (H-20261015-who-may-turn-someone): the desk
              saw this diver and refused them, which is not "did not arrive". */}
          {turnedAway ? (
            <p className="mt-1 text-sm font-medium text-foreground">
              {t("checkIn.turnAway.line", { reason: row.turnedAwayReason ?? "unstated" })}
            </p>
          ) : null}
          {offer ? (
            <NoShowSalvage
              offer={offer}
              seat={{
                shopSlug,
                tripId,
                diver: { id: row.personId, name: row.personName, bookingId: row.bookingId },
                turnedAway,
                moveClosed: turnedAwayAfterStart || partyLeads.has(row.bookingId),
              }}
              formatWhen={(startsAt) => formatWeekdayTime(startsAt, locale, timeZone)}
              offerAction={offerAnotherDayAction.bind(null, tripId)}
              t={t}
            />
          ) : null}
        </>
      ) : null,
  };
}

/** A released seat's one act: "They're here", until the desk has said it. */
function releasedSeatControl({
  row,
  observedHere,
  turnedAwayAfterStart,
  undoNoShow,
  t,
}: {
  row: { bookingId: string; personName: string };
  observedHere: ReadonlySet<string>;
  turnedAwayAfterStart: boolean;
  undoNoShow: (formData: FormData) => Promise<void>;
  t: StaffTranslator;
}): ReactNode {
  if (observedHere.has(row.bookingId)) {
    return (
      <p className="text-sm font-medium text-warning-strong">{t("checkIn.noShow.hereWaiting")}</p>
    );
  }
  if (turnedAwayAfterStart) return null;
  return (
    <RowActionForm action={undoNoShow} sendFailedLabel={t("checkIn.sendFailedButton")}>
      <input type="hidden" name="bookingId" value={row.bookingId} />
      {/* One key per drawn tap: a resend of this form is the same observation. */}
      <input type="hidden" name="observationKey" value={randomUUID()} />
      <SubmitButton
        pendingLabel={t("checkIn.noShow.undoing")}
        ariaLabel={t("checkIn.noShow.undoAriaLabel", { name: row.personName })}
        className={buttonClass({ variant: "ghost", size: "sm" })}
      >
        {t("checkIn.noShow.undo")}
      </SubmitButton>
    </RowActionForm>
  );
}

/**
 * **Undo on every arrived row, blocked or not**: a diver who went blocked after arriving
 * still has to be walked back, and taking a state away can never add risk.
 */
function arrivedSeat(row: CheckInQueueRow, desk: DeskReading): SeatAtDesk {
  const { shopSlug, tripId, t } = desk;
  const control = (
    <ArrivalTap
      action={undoCheckInAction.bind(null, tripId)}
      bookingId={row.bookingId}
      checkedIn
      label={presenceText(t, "arrived")}
      pendingLabel={t("words.busy.undoing")}
      ariaLabel={t("checkIn.undoAriaLabel", { name: row.personName })}
      sendFailedLabel={t("checkIn.sendFailed")}
    />
  );
  // A diver who arrived and has since gone blocked can still be sent
  // home, until the boat leaves with them.
  if (row.readiness.status !== "ready") return { control, acts: turnAwayActs(row, desk) };
  // **The paper pass, on the arrived and cleared row and nowhere else**: for the diver at the desk
  // with no phone, the moment just after their name is ticked.
  return {
    control,
    below: (
      <Link
        href={paperPassPath(shopSlug, tripId, row.bookingId)}
        className={buttonClass({ variant: "link", size: "sm", flush: true })}
      >
        {t("print.counter.passDoor")}
      </Link>
    ),
  };
}

function expectedSeat(row: CheckInQueueRow, desk: DeskReading): SeatAtDesk {
  const { tripId, t } = desk;
  if (row.readiness.status !== "ready") {
    // A blocked guest may be turned away, after "Not here" on the opened guest.
    return { acts: [...notHereActs(row, desk), ...turnAwayActs(row, desk)] };
  }
  return {
    control: (
      <ArrivalTap
        action={checkInAction.bind(null, tripId)}
        bookingId={row.bookingId}
        checkedIn={false}
        label={t("checkIn.checkInButton")}
        pendingLabel={t("checkIn.checkingIn")}
        ariaLabel={t("checkIn.checkInAriaLabel", { name: row.personName })}
        sendFailedLabel={t("checkIn.sendFailed")}
      />
    ),
    acts: notHereActs(row, desk),
  };
}

/**
 * **"Not here" opens when the boat leaves without them**, says something different once it is
 * gone, and opens on a blocked row too: the diver who never signed is the commonest no-show, and a
 * door that waited for the release would invite somebody to record one for a person who is not there.
 */
function notHereActs(row: CheckInQueueRow, { tripId, now, t }: DeskReading): ArrivalAct[] {
  const gate = noShowGate({
    bookingStatus: row.bookingStatus,
    onTheWater: row.onTheWater,
    tripStatus: "scheduled",
    startsAt: row.startsAt,
    now,
  });
  if (gate !== "eligible") return [];
  return [
    {
      key: "not-here",
      label: t("checkIn.noShow.door"),
      sheet: (
        <NoShowConfirm
          action={markNoShowAction.bind(null, tripId)}
          bookingId={row.bookingId}
          personName={row.personName}
          claim={noShowClaim({ startsAt: row.startsAt, now })}
          t={t}
          dismiss={<GuestActionDismiss>{t("words.dismiss.neverMind")}</GuestActionDismiss>}
        />
      ),
    },
  ];
}

/**
 * **"Turned away" on a blocked row, before the boat leaves too** (H-20261015-who-may-turn-someone:
 * any active staff, blocked rows only). A rare act, so it waits on the opened guest's More menu
 * beside "Not here" (ADR 20261117-trip-page-clock).
 */
function turnAwayActs(row: CheckInQueueRow, { tripId, now, t }: DeskReading): ArrivalAct[] {
  const reasons = turnAwayOffer({
    bookingStatus: row.bookingStatus,
    checkedIn: row.checkedIn,
    onTheWater: row.onTheWater,
    tripStatus: "scheduled",
    startsAt: row.startsAt,
    now,
    readiness: row.readiness,
  });
  if (reasons.length === 0) return [];
  return [
    {
      key: "turn-away",
      label: t("checkIn.turnAway.door"),
      sheet: (
        <TurnAwayForm
          action={turnAwayAction.bind(null, tripId)}
          bookingId={row.bookingId}
          personName={row.personName}
          reasons={reasons}
          t={t}
          dismiss={<GuestActionDismiss>{t("words.dismiss.neverMind")}</GuestActionDismiss>}
        />
      ),
    },
  ];
}
