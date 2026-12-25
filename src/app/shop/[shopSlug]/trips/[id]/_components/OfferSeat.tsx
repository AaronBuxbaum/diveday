"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import {
  holdSendAction,
  releaseHeldSendAction,
  undoHeldSendAction,
} from "@/app/actions/held-sends";
import { copyToClipboard } from "@/components/Copyable";
import { SendHold } from "@/components/SendHold";
import { sendHoldCopy } from "@/components/send-hold-copy";
import { buttonClass } from "@/components/ui/button";
import { useDismissAfter } from "@/components/use-dismiss-after";
import type { HeldSendOutcome } from "@/db/messages/held-sends";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { useOfferDiscountBlank } from "./OfferDiscountProvider";
import { type CopiedOffer, OfferFallbacks } from "./OfferFallbacks";
import {
  type OfferedTrip,
  type OfferFallback,
  type OfferSeatInterest,
  offerFallback,
} from "./offer-fallback";

export type { OfferSeatInterest } from "./offer-fallback";

/** What the held send answered for one interest (`SeatOfferDelivery`). */
export type OfferSeatResult = { interestId: string; delivery: string };

/** How long a button says what it just did. */
const SAID_MS = 4000;

/** One held `seat_offer` send for the supplied interests, with Undo. */
export function OfferSeat({
  formId,
  tripId,
  interests,
  label,
  ariaLabel,
  offeredLabel,
  bookingPath,
  shopName,
  tripTitle,
  tripWhen,
  discountFields = null,
  quiet = false,
  once = false,
  onDone,
}: OfferedTrip & {
  /** Unique on the page: the tick boxes name it. */
  formId: string;
  tripId: string;
  interests: OfferSeatInterest[];
  /** The button's words: "Offer a seat", or the Today row's "Offer a seat to Ana". */
  label?: string;
  /** The button's name for a reader when its words repeat down a list: "Offer Ana a seat". */
  ariaLabel?: string;
  /** "offered 2h ago", when the interest was already offered this seat. */
  offeredLabel?: string;
  /** The discount's rider (`OfferDiscountRider`), for a role that may discount. */
  discountFields?: ReactNode;
  /** Ghost weight, for a list where the button repeats on every row (Filling's fill card). */
  quiet?: boolean;
  /**
   * One press, one batch ("Offer seats"): once the send has answered, the button is gone, and a
   * diver the server skipped because they were emailed inside the resend window gets no "write to
   * them yourself" either.
   */
  once?: boolean;
  /** Told once the held send has answered, with what it answered for each interest. */
  onDone?: (results: OfferSeatResult[]) => void;
}) {
  const t = useStaffTranslations();
  const router = useRouter();
  const [emailed, , sayEmailed] = useDismissAfter(false, SAID_MS);
  const [spent, setSpent] = useState(false);
  const [fallbacks, setFallbacks] = useState<OfferFallback[]>([]);
  const [copied, , sayCopied] = useDismissAfter<CopiedOffer | null>(null, SAID_MS);

  async function copyMessage({ interest, message }: OfferFallback) {
    sayCopied({ interestId: interest.interestId, ok: await copyToClipboard(message) });
  }

  function onOutcome(outcome: HeldSendOutcome & { redirectTo?: string }) {
    const results = outcome.kind === "seat_offer" ? outcome.results : [];
    // In a batch, "already emailed" is an answer, not a failure to work around.
    const reached = (delivery: string) =>
      delivery === "sent" || (once && delivery === "already_sent");
    const failed = results
      .filter((result) => !reached(result.delivery))
      .flatMap((result) =>
        interests.filter((interest) => interest.interestId === result.interestId),
      );
    const next = failed.map((interest) =>
      offerFallback(t, interest, { bookingPath, shopName, tripTitle, tripWhen }),
    );
    setFallbacks(next);
    if (!once && failed.length < results.length) sayEmailed(true);
    if (once) setSpent(true);
    onDone?.(results);
    // A deal's outcome carries the notice the shop answers it with (sent, or
    // why not), on the Details history; follow it unless a composer is open.
    if (outcome.redirectTo && next.length === 0) router.push(outcome.redirectTo);
    const only = next.length === 1 ? next[0] : undefined;
    if (only?.mailto) window.location.href = only.mailto;
    else if (only) void copyMessage(only);
  }

  const discountBlank = useOfferDiscountBlank();

  return (
    <div className="flex flex-col items-start gap-1">
      <SendHold
        className="contents"
        formId={formId}
        hold={holdSendAction}
        undo={undoHeldSendAction}
        release={releaseHeldSendAction}
        onOutcome={onOutcome}
        copy={sendHoldCopy(t)}
      >
        <input type="hidden" name="holdKind" value="seat_offer" />
        <input type="hidden" name="tripId" value={tripId} />
        {interests.map((interest) => (
          <input
            key={interest.interestId}
            type="hidden"
            name="interestId"
            value={interest.interestId}
          />
        ))}
        {discountFields}
        <button
          type="submit"
          hidden={spent}
          disabled={interests.length === 0 || discountBlank || spent}
          aria-label={emailed ? undefined : ariaLabel}
          className={buttonClass({
            variant: quiet ? "ghost" : "secondary",
            size: "sm",
            className: "shrink-0",
          })}
        >
          <span aria-live="polite">
            {emailed ? t("trips.whoWantsIn.sent") : (label ?? t("trips.whoWantsIn.offerSeat"))}
          </span>
        </button>
      </SendHold>
      {offeredLabel ? <span className="text-xs text-muted">{offeredLabel}</span> : null}
      <OfferFallbacks
        fallbacks={fallbacks}
        copied={copied}
        onCopy={(fallback) => void copyMessage(fallback)}
      />
    </div>
  );
}
