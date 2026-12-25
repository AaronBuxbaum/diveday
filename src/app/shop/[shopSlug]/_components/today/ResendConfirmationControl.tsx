"use client";

import { useActionState } from "react";
import { IDLE_RESEND_STATE } from "@/app/actions/notification-resend-types";
import { resendConfirmationAction } from "@/app/actions/notifications";
import { ActionResultNotice } from "@/app/shop/[shopSlug]/_components/today/ActionResultNotice";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/** A resend that could not go out, by why. */
const ERROR_KEYS = {
  invalid: "today.resendConfirmation.errors.invalid",
  no_email: "today.resendConfirmation.errors.noEmail",
  not_configured: "today.resendConfirmation.errors.notConfigured",
  failed: "today.resendConfirmation.errors.failed",
} as const;

/**
 * One-tap re-send of a failed booking confirmation on the Today queue. Falls back to a plain form
 * post before hydration.
 */
export function ResendConfirmationControl({
  bookingIds,
  label,
}: {
  /** One booking, or every one a batched row stands for. */
  bookingIds: readonly string[];
  label: string;
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(resendConfirmationAction, IDLE_RESEND_STATE);

  return (
    <div className="sm:text-end">
      <form action={formAction} className="flex sm:inline-flex">
        {bookingIds.map((id) => (
          <input key={id} type="hidden" name="bookingId" value={id} />
        ))}
        <SubmitButton
          pendingLabel={t("today.resendConfirmation.resending")}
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
        sentMessage={t(
          bookingIds.length > 1
            ? "today.resendConfirmation.confirmationsResent"
            : "today.resendConfirmation.confirmationResent",
        )}
        errorMessage={state.status === "error" ? t(ERROR_KEYS[state.reason]) : undefined}
      />
    </div>
  );
}
