"use client";

import { useActionState } from "react";
import { IDLE_RESEND_STATE } from "@/app/actions/notification-resend-types";
import { resendConfirmationAction } from "@/app/actions/notifications";
import { ActionResultNotice } from "@/app/shop/[shopSlug]/_components/today/ActionResultNotice";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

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
  const errorCopy = {
    invalid: t("today.resendConfirmation.errors.invalid"),
    no_email: t("today.resendConfirmation.errors.noEmail"),
    not_configured: t("today.resendConfirmation.errors.notConfigured"),
    failed: t("today.resendConfirmation.errors.failed"),
  } as const;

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
        sentMessage={
          bookingIds.length > 1
            ? t("today.resendConfirmation.confirmationsResent")
            : t("today.resendConfirmation.confirmationResent")
        }
        errorMessage={state.status === "error" ? errorCopy[state.reason] : undefined}
      />
    </div>
  );
}
