"use client";

import { type ReactNode, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { useLandedFragment, usePressedFragmentLink } from "@/components/use-landed-fragment";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { OfferSeat, type OfferSeatInterest, type OfferSeatResult } from "./OfferSeat";

/** One batch of "Offer seats": who it writes to, in the words that name them. */
export type BulkOfferBatch = {
  interests: OfferSeatInterest[];
  /** "Email an offer to Ravi Menon, Hana Kobayashi, and Naledi Khumalo." */
  names: string;
  /** "Send 3 offers" */
  send: string;
  /** "Offer the next 3", drawn once this batch is spent and another waits. */
  next: string;
};

const idsOf = (batch: BulkOfferBatch) => batch.interests.map((each) => each.interestId).join(",");

/**
 * **The page's "Offer seats", opened in one step.** The primary beside the sentence links to this
 * panel's anchor; the panel is closed until that link is followed (or the page lands on the
 * anchor), so the card carries no second toggle.
 */
export function OfferSeatsReveal({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const reveal = (fragment: string) => {
    if (fragment !== id) return;
    // Now, not at the next draw: the browser is about to scroll to it.
    if (ref.current) ref.current.hidden = false;
    setOpen(true);
  };
  useLandedFragment(reveal);
  usePressedFragmentLink(reveal);
  return (
    <>
      <div id={id} className="scroll-mt-24" />
      <div ref={ref} hidden={!open} data-offer-seats-panel="">
        {children}
      </div>
    </>
  );
}

/** **Offer seats, confirmed**: the sentence naming everyone one press writes to, and the press. */
export function BulkOffer({
  batch: latest,
  tripId,
  bookingPath,
  shopName,
  tripTitle,
  tripWhen,
  locale,
  discount = null,
  discountFields = null,
}: {
  /** The candidates as the server reads them now. */
  batch: BulkOfferBatch;
  tripId: string;
  bookingPath: string;
  shopName: string;
  tripTitle: string;
  tripWhen: string;
  locale: string;
  /** "Add a discount to offers", for a role that may discount: it rides with this batch and every row's offer. */
  discount?: ReactNode;
  discountFields?: ReactNode;
}) {
  const t = useStaffTranslations();
  const [held, setBatch] = useState(latest);
  const [answered, setAnswered] = useState<OfferSeatResult[] | null>(null);
  // Mounted with nobody to offer (the card keeps this panel so a spent batch's result outlives the
  // refresh that empties the line): the first people to arrive are the batch.
  const batch = held.interests.length === 0 && !answered ? latest : held;
  const key = idsOf(batch);
  const another = answered !== null && latest.interests.length > 0 && idsOf(latest) !== key;
  const skipped = (answered ?? [])
    .filter((each) => each.delivery === "already_sent")
    .flatMap((each) => batch.interests.filter((one) => one.interestId === each.interestId))
    .map((one) => one.name);
  if (batch.interests.length === 0) return null;
  return (
    <div data-bulk-offer="" className="space-y-3 border-b border-border px-4 pt-2 pb-4 sm:px-6">
      <p className="[overflow-wrap:anywhere]">{batch.names}</p>
      {answered ? (
        <p role="status" data-bulk-offer-result="" className="text-sm font-medium">
          {t("trips.clock.filling.offerResult", {
            sent: answered.filter((each) => each.delivery === "sent").length,
            total: batch.interests.length,
          })}
          {skipped.length > 0 ? (
            <span className="font-normal text-muted">
              {" "}
              {t("trips.clock.filling.offerAlreadyEmailed", {
                names: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
                  skipped,
                ),
              })}
            </span>
          ) : null}
        </p>
      ) : (
        discount
      )}
      <OfferSeat
        key={key}
        formId="offer-seats-batch"
        tripId={tripId}
        interests={batch.interests}
        label={batch.send}
        bookingPath={bookingPath}
        shopName={shopName}
        tripTitle={tripTitle}
        tripWhen={tripWhen}
        discountFields={discountFields}
        once
        onDone={setAnswered}
      />
      {another ? (
        <TapButton
          onClick={() => {
            setBatch(latest);
            setAnswered(null);
          }}
          className={buttonClass({ variant: "link", size: "sm" })}
        >
          {latest.next}
        </TapButton>
      ) : null}
    </div>
  );
}
