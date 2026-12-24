"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { fill } from "@/i18n/fill";
import { cachedListFormat } from "@/lib/time/intl-cache";
import {
  OfferSeat,
  type OfferSeatCopy,
  type OfferSeatInterest,
  type OfferSeatResult,
} from "./OfferSeat";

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

/** What the panel says once the send has answered; templates, filled in the browser. */
export type BulkOfferResultCopy = {
  /** "{sent} of {total} sent." */
  // copy-type-ok: there when the rule was set
  sent: string;
  /** "Already emailed in the last 24 hours: {names}." */
  // copy-type-ok: there when the rule was set
  alreadyEmailed: string;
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
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const reveal = (hash: string) => {
      if (hash !== `#${id}`) return;
      if (ref.current) ref.current.hidden = false;
      setOpen(true);
    };
    const sync = () => reveal(window.location.hash);
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      const to = new URL(link.href);
      if (to.origin === window.location.origin && to.pathname === window.location.pathname)
        reveal(to.hash);
    };
    sync();
    window.addEventListener("hashchange", sync);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", sync);
      document.removeEventListener("click", onClick, true);
    };
  }, [id]);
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
  copy,
  result,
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
  copy: OfferSeatCopy;
  result: BulkOfferResultCopy;
  locale: string;
  /** "Add a discount to offers", for a role that may discount: it rides with this batch and every row's offer. */
  discount?: ReactNode;
  discountFields?: ReactNode;
}) {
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
          {fill(result.sent, {
            sent: answered.filter((each) => each.delivery === "sent").length,
            total: batch.interests.length,
          })}
          {skipped.length > 0 ? (
            <span className="font-normal text-muted">
              {" "}
              {fill(result.alreadyEmailed, {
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
        copy={copy}
        discountFields={discountFields}
        once
        onDone={setAnswered}
      />
      {another ? (
        <button
          type="button"
          onClick={() => {
            setBatch(latest);
            setAnswered(null);
          }}
          className={buttonClass({ variant: "link", size: "sm" })}
        >
          {latest.next}
        </button>
      ) : null}
    </div>
  );
}
