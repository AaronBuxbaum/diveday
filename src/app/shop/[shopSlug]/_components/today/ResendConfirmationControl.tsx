"use client";

import { useActionState } from "react";
import { IDLE_RESEND_STATE } from "@/app/actions/notification-resend-types";
import { resendConfirmationAction } from "@/app/actions/notifications";
import { ActionResultNotice } from "@/app/shop/[shopSlug]/_components/today/ActionResultNotice";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";

export type ResendConfirmationCopy = {
  // copy-type-ok: there when the rule was set
  resending: string;
  // copy-type-ok: there when the rule was set
  confirmationResent: string;
  /** The same, for a batched row that resent several. */
  // copy-type-ok: there when the rule was set
  confirmationsResent: string;
  errors: {
    // copy-type-ok: there when the rule was set
    invalid: string;
    // copy-type-ok: there when the rule was set
    noEmail: string;
    // copy-type-ok: there when the rule was set
    notConfigured: string;
    // copy-type-ok: there when the rule was set
    failed: string;
  };
};

/**
 * One-tap re-send of a failed booking confirmation on the Today queue. Falls back to a plain form
 * post before hydration.
 */
export function ResendConfirmationControl({
  bookingIds,
  label,
  copy,
}: {
  /** One booking, or every one a batched row stands for. */
  bookingIds: readonly string[];
  label: string;
  copy: ResendConfirmationCopy;
}) {
  const [state, formAction] = useActionState(resendConfirmationAction, IDLE_RESEND_STATE);
  const errorCopy = {
    invalid: copy.errors.invalid,
    no_email: copy.errors.noEmail,
    not_configured: copy.errors.notConfigured,
    failed: copy.errors.failed,
  } as const;

  return (
    <div className="sm:text-end">
      <form action={formAction} className="flex sm:inline-flex">
        {bookingIds.map((id) => (
          <input key={id} type="hidden" name="bookingId" value={id} />
        ))}
        <SubmitButton
          pendingLabel={copy.resending}
          className={buttonClass({
            variant: "secondary",
            size: "sm",
            className: "w-full shrink-0 sm:w-auto",
          })}
        >
          {label}
        </SubmitButton>
      </form>
      <ActionResultNotice
        status={state.status}
        sentMessage={bookingIds.length > 1 ? copy.confirmationsResent : copy.confirmationResent}
        errorMessage={state.status === "error" ? errorCopy[state.reason] : undefined}
      />
    </div>
  );
}
