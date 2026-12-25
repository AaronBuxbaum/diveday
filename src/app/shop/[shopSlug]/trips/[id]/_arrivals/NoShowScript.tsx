import Link from "next/link";
import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { NoShowClaim, SalvageOffer } from "@/lib/boarding/no-show";
import { shopPath } from "@/lib/platform/staff-notices";
import { whoWantsInHref } from "@/lib/trips/trip-clock";
import { RowActionForm } from "./RowActionForm";

/**
 * Recording a diver as not here, from the opened guest's "Not here" (its More menu): the confirm is
 * explicit, undoable, and names the diver accessibly, with "Never mind" beside it as every sheet has.
 */
export function NoShowConfirm({
  action,
  bookingId,
  personName,
  claim,
  t,
  dismiss,
}: {
  action: (formData: FormData) => Promise<void>;
  bookingId: string;
  personName: string;
  claim: NoShowClaim;
  t: StaffTranslator;
  /** "Never mind", beside the confirm as on every sheet of the opened guest. */
  dismiss?: ReactNode;
}) {
  return (
    <RowActionForm action={action} sendFailedLabel={t("checkIn.sendFailedButton")}>
      <input type="hidden" name="bookingId" value={bookingId} />
      <div className="space-y-3">
        <p className="text-sm">
          {t(
            claim === "did_not_dive"
              ? "checkIn.noShow.sailedConsequence"
              : "checkIn.noShow.consequence",
          )}
        </p>
        <div className="flex flex-wrap gap-3">
          <SubmitButton
            pendingLabel={t("checkIn.noShow.confirming")}
            ariaLabel={t("checkIn.noShow.confirmAriaLabel", { name: personName })}
            observabilityAction="mark_no_show"
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("checkIn.noShow.confirm")}
          </SubmitButton>
          {dismiss}
        </div>
      </div>
    </RowActionForm>
  );
}

type ReleasedSeat = {
  shopSlug: string;
  tripId: string;
  /** Diver whose seat was released and who is offered rebooking. */
  diver: { id: string; name: string; bookingId: string };
  /** Turn-away rebooking moves this diver's existing seat; it does not create
   * a second booking or issue a refund.
   */
  turnedAway: boolean;
  /** The existing seat cannot be moved; link to its Remove action. */
  moveClosed: boolean;
};

export function NoShowSalvage({
  offer,
  seat,
  formatWhen,
  offerAction,
  t,
}: {
  offer: SalvageOffer;
  seat: ReleasedSeat;
  /** The page holds the locale and the shop's zone; this holds neither. */
  formatWhen: (startsAt: Date) => string;
  /** Sends a rebooking offer to the diver; absent, the panel only links to seating them. */
  offerAction?: (formData: FormData) => Promise<void>;
  t: StaffTranslator;
}) {
  const days = offer.kind === "rebook" && !seat.turnedAway ? offer.departures : [];
  return (
    <div className="pb-3 text-sm">
      <p className="text-muted">{salvageLine(offer, seat, t)}</p>
      {offer.kind === "waitlist" ? (
        <ul className="mt-1 flex flex-col gap-1">
          <SalvageDoor href={whoWantsInHref(`/shop/${seat.shopSlug}/trips/${seat.tripId}`)}>
            {t("checkIn.noShow.waitingDoor")}
          </SalvageDoor>
        </ul>
      ) : days.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-1">
          {days.map((departure) => {
            const day = { title: departure.title, when: formatWhen(departure.startsAt) };
            return (
              <SalvageDoor
                key={departure.tripId}
                href={`/shop/${seat.shopSlug}/trips/${departure.tripId}?add=1&person=${encodeURIComponent(seat.diver.id)}`}
                beside={
                  offerAction ? (
                    <OfferDayForm
                      action={offerAction}
                      tripId={departure.tripId}
                      personId={seat.diver.id}
                      ariaLabel={t("checkIn.noShow.offerAriaLabel", {
                        name: seat.diver.name,
                        ...day,
                      })}
                      t={t}
                    />
                  ) : null
                }
              >
                {t("checkIn.noShow.rebookDoor", day)}
              </SalvageDoor>
            );
          })}
        </ul>
      ) : null}
      <SalvageMoney seat={seat} t={t} />
    </div>
  );
}

function salvageLine(offer: SalvageOffer, seat: ReleasedSeat, t: StaffTranslator): string {
  if (offer.kind === "waitlist") return t("checkIn.noShow.waiting", { count: offer.count });
  if (seat.turnedAway) return t("checkIn.turnAway.noWaitlist");
  return offer.kind === "rebook"
    ? t("checkIn.noShow.rebook", { name: seat.diver.name })
    : t("checkIn.noShow.nothing");
}

function SalvageDoor({
  href,
  beside,
  children,
}: {
  href: string;
  beside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4">
      <Link
        href={href}
        className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
      >
        {children}
      </Link>
      {beside}
    </li>
  );
}

export function OfferDayForm({
  action,
  tripId,
  personId,
  ariaLabel,
  t,
}: {
  action: (formData: FormData) => Promise<void>;
  tripId: string;
  personId: string;
  ariaLabel: string;
  t: StaffTranslator;
}) {
  return (
    <RowActionForm action={action} sendFailedLabel={t("checkIn.sendFailedButton")}>
      <input type="hidden" name="offerTripId" value={tripId} />
      <input type="hidden" name="personId" value={personId} />
      <SubmitButton
        pendingLabel={t("words.busy.sending")}
        ariaLabel={ariaLabel}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {t("checkIn.noShow.offerSend")}
      </SubmitButton>
    </RowActionForm>
  );
}

function SalvageMoney({ seat, t }: { seat: ReleasedSeat; t: StaffTranslator }) {
  const { shopSlug, tripId, diver } = seat;
  // A turned-away diver's existing seat: its Move panel, or its row when Move is closed.
  const row = shopPath(shopSlug, "trips", tripId);
  const door = !seat.turnedAway
    ? {
        href: `/shop/${shopSlug}/orders?personId=${encodeURIComponent(diver.id)}`,
        label: t("checkIn.noShow.moneyDoor"),
      }
    : seat.moveClosed
      ? { href: `${row}#booking-${diver.bookingId}`, label: t("checkIn.turnAway.moneyRemoveDoor") }
      : {
          href: `${row}#move-booking-${diver.bookingId}`,
          label: t("checkIn.turnAway.moneyMoveDoor"),
        };
  return (
    <p className="mt-2 text-muted">
      {t(seat.turnedAway ? "checkIn.turnAway.money" : "checkIn.noShow.money")}{" "}
      <Link
        href={door.href}
        className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
      >
        {door.label}
      </Link>
    </p>
  );
}
