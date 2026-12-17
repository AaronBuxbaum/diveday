"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { ScrollToHash } from "@/components/ScrollToHash";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DisclosureRow, DisclosureRowMessage } from "@/components/ui/disclosure";
import { controlClass, Field } from "@/components/ui/form";
import { FIND_MY_BOOKING_FRAGMENT } from "@/lib/public-site/public-routes";
import { type FindMyBookingFormState, requestFindMyBookingAction } from "../actions";

const INITIAL_STATE: FindMyBookingFormState = {};

/**
 * "Can't find your link?" — the way back for a diver whose confirmation email went to spam, was
 * mistyped, or was never read before checking out of the hotel.
 */
export function FindMyBookingForm({ shopSlug }: { shopSlug: string }) {
  const t = useTranslations();
  const [state, formAction] = useActionState(
    requestFindMyBookingAction.bind(null, shopSlug),
    INITIAL_STATE,
  );

  if (state.success) {
    return (
      <DisclosureRowMessage id={FIND_MY_BOOKING_FRAGMENT} heading={t("findMyBooking.sentHeading")}>
        {t("findMyBooking.sentBody")}
      </DisclosureRowMessage>
    );
  }

  return (
    <DisclosureRow id={FIND_MY_BOOKING_FRAGMENT} heading={t("findMyBooking.heading")}>
      <ScrollToHash onlyHash={FIND_MY_BOOKING_FRAGMENT} focusSelector='input[name="email"]' />
      <p className="text-sm text-muted">{t("findMyBooking.body")}</p>
      <form action={formAction} className="mt-4 flex flex-wrap items-end gap-3">
        <Field label={t("common.email")} className="min-w-64 flex-1">
          <input
            name="email"
            type="email"
            required
            maxLength={200}
            inputMode="email"
            autoComplete="email"
            className={controlClass}
          />
        </Field>
        <SubmitButton
          pendingLabel={t("words.busy.sending")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("findMyBooking.submit")}
        </SubmitButton>
      </form>
    </DisclosureRow>
  );
}
