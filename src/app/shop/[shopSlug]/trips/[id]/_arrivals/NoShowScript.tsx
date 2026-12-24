import Link from "next/link";
import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { RowActionForm } from "./RowActionForm";

/**
 * Recording a diver as not here, from the opened guest's "Not here" (its More menu): the confirm is
 * explicit, undoable, and names the diver accessibly. ADR 20260730-staff-copy-localization covers
 * page-resolved staff copy.
 */

export type NoShowScriptCopy = {
  /** The closed disclosure: two words, no promise and no question mark. */
  // copy-type-ok: there when the rule was set
  door: string;
  /** What the confirm does, in one sentence, including that it can be undone. */
  // copy-type-ok: there when the rule was set
  consequence: string;
  // copy-type-ok: there when the rule was set
  confirm: string;
  // copy-type-ok: there when the rule was set
  confirming: string;
  /** Names the diver — one row's confirm must not read like every other row's. */
  // copy-type-ok: there when the rule was set
  confirmAriaLabel: string;
  /** What this script says when the send did not go through. */
  // copy-type-ok: there when the rule was set
  sendFailed: string;
};

/**
 * The confirm itself: what the tap records, and the one button, as the opened
 * guest's sheet (its More menu), with "Never mind" beside it as every sheet has.
 */
export function NoShowConfirm({
  action,
  bookingId,
  copy,
  dismiss,
}: {
  action: (formData: FormData) => Promise<void>;
  bookingId: string;
  copy: Omit<NoShowScriptCopy, "door">;
  /** "Never mind", beside the confirm as on every sheet of the opened guest. */
  dismiss?: ReactNode;
}) {
  return (
    <RowActionForm action={action} sendFailedLabel={copy.sendFailed}>
      <input type="hidden" name="bookingId" value={bookingId} />
      <div className="space-y-3">
        <p className="text-sm">{copy.consequence}</p>
        <div className="flex flex-wrap gap-3">
          <SubmitButton
            pendingLabel={copy.confirming}
            ariaLabel={copy.confirmAriaLabel}
            observabilityAction="mark_no_show"
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {copy.confirm}
          </SubmitButton>
          {dismiss}
        </div>
      </div>
    </RowActionForm>
  );
}

/** What the shop can still do once the seat is released, already worded. */
export type NoShowSalvageCopy = {
  /**
   * One line naming the offer **and who it is for**: the divers waiting for
   * this seat, or the diver, by name, the shop can put on another day.
   */
  // copy-type-ok: there when the rule was set
  line: string;
  /** Where to act on it. At most two — the wait list, or two days to seat them on. */
  links: readonly {
    // copy-type-ok: there when the rule was set
    href: string;
    // copy-type-ok: there when the rule was set
    label: string;
    /**
     * The same day, sent to the diver instead of seated by the desk: the departure the button
     * invites them to, and the
     * button's name for a screen reader, which names the diver and the day.
     */
    // copy-type-ok: there when the rule was set
    offer?: { tripId: string; ariaLabel: string };
  }[];
  /** The send button's words and whom it sends to; present only on the rebooking offer. */
  // copy-type-ok: there when the rule was set
  offerCopy?: { personId: string; label: string; pending: string; sendFailed: string };
  /** Fare handling is copy and a link only; there is no charge or refund control. */
  // copy-type-ok: there when the rule was set
  money: { line: string; href?: string; label?: string };
};

export function NoShowSalvage({
  copy,
  offerAction,
}: {
  copy: NoShowSalvageCopy;
  /** Sends a rebooking offer to the diver; absent, the panel only links to seating them. */
  offerAction?: (formData: FormData) => Promise<void>;
}) {
  const offerCopy = copy.offerCopy;
  return (
    <div className="pb-3 text-sm">
      <p className="text-muted">{copy.line}</p>
      {copy.links.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-1">
          {copy.links.map((link) => (
            <li key={link.href} className="flex flex-wrap items-center gap-x-4">
              <Link
                href={link.href}
                className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
              >
                {link.label}
              </Link>
              {link.offer && offerAction && offerCopy ? (
                <RowActionForm action={offerAction} sendFailedLabel={offerCopy.sendFailed}>
                  <input type="hidden" name="offerTripId" value={link.offer.tripId} />
                  <input type="hidden" name="personId" value={offerCopy.personId} />
                  <SubmitButton
                    pendingLabel={offerCopy.pending}
                    ariaLabel={link.offer.ariaLabel}
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                  >
                    {offerCopy.label}
                  </SubmitButton>
                </RowActionForm>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-muted">
        {copy.money.line}
        {copy.money.href && copy.money.label ? (
          <>
            {" "}
            <Link
              href={copy.money.href}
              className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
            >
              {copy.money.label}
            </Link>
          </>
        ) : null}
      </p>
    </div>
  );
}
