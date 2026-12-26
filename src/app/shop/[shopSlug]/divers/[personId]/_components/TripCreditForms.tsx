"use client";

import { useActionState, useState } from "react";
import { PriceField } from "@/components/PriceField";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { forgivingCopy } from "@/components/ui/forgiving-copy";
import { ChoiceFieldset, controlClass, Field, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { formatMoneyCents } from "@/lib/time/format";
import { tripCreditAction } from "../trip-credit-actions";

const ERROR_KEYS = {
  invalid: "divers.tripCredit.errors.invalid",
  not_authorized: "divers.tripCredit.errors.notAuthorized",
  not_found: "divers.tripCredit.errors.notFound",
  unavailable: "divers.tripCredit.errors.unavailable",
  insufficient: "divers.tripCredit.errors.insufficient",
  changed: "divers.tripCredit.errors.changed",
  busy: "divers.tripCredit.errors.busy",
} as const;

type Option = {
  bookingId: string;
  attemptId: string;
  title: string;
  date: string;
  fareCents: number;
};

/** One explicit grant intent at a time; a second grant requires choosing Grant more. */
export function TripCreditForms({
  personId,
  currency,
  locale,
  balanceCents,
  canGrant,
  grantAttemptId,
  options,
}: {
  personId: string;
  currency: string;
  locale: string;
  balanceCents: number;
  canGrant: boolean;
  grantAttemptId: string;
  options: Option[];
}) {
  const t = useStaffTranslations();
  const [grantId, setGrantId] = useState(grantAttemptId);
  const [grantComplete, setGrantComplete] = useState(false);
  const [state, action, pending] = useActionState(
    async (previous: Parameters<typeof tripCreditAction>[0], data: FormData) => {
      const next = await tripCreditAction(previous, data);
      if (next?.ok && next.kind === "grant") setGrantComplete(true);
      return next;
    },
    null,
  );
  function scope(attemptId: string, kind: "grant" | "redeem") {
    return (
      <>
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="currency" value={currency} />
        <input type="hidden" name="attemptId" value={attemptId} />
        <input type="hidden" name="kind" value={kind} />
      </>
    );
  }
  return (
    <div className="space-y-5 pt-2">
      <p className="text-sm text-muted">{t("divers.tripCredit.policy")}</p>
      {state?.ok ? (
        <p className="text-sm font-medium">
          {t(state.kind === "grant" ? "divers.tripCredit.granted" : "divers.tripCredit.applied", {
            amount: formatMoneyCents(state.amountCents, state.currency, locale),
            balance: formatMoneyCents(state.balanceCents, state.currency, locale),
          })}
        </p>
      ) : null}
      <FormStatus tone="danger">
        {state && !state.ok ? t(ERROR_KEYS[state.reason]) : undefined}
      </FormStatus>
      {canGrant ? (
        grantComplete ? (
          <TapButton
            className={buttonClass({ variant: "secondary" })}
            onClick={() => {
              setGrantId(crypto.randomUUID());
              setGrantComplete(false);
            }}
          >
            {t("divers.tripCredit.more")}
          </TapButton>
        ) : (
          <form key={grantId} action={action} className="space-y-3">
            {scope(grantId, "grant")}
            <ChoiceFieldset legend={t("divers.tripCredit.grant")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <PriceField
                  name="amount"
                  label={t("divers.tripCredit.amount", { currency: currency.toUpperCase() })}
                  cents={null}
                  currency={currency}
                  locale={locale}
                  copy={forgivingCopy(t)}
                />
                <Field label={t("divers.tripCredit.reason")}>
                  <Select name="reason" className={controlClass}>
                    <option value="goodwill">{t("divers.tripCredit.goodwill")}</option>
                    <option value="promotion">{t("divers.tripCredit.promotion")}</option>
                  </Select>
                </Field>
              </div>
            </ChoiceFieldset>
            <SubmitButton
              pendingLabel={t("words.busy.saving")}
              disabled={pending}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("divers.tripCredit.grant")}
            </SubmitButton>
          </form>
        )
      ) : null}
      <div className="space-y-3">
        <p className="text-sm font-medium">{t("divers.tripCredit.eligible")}</p>
        {options.length ? (
          <ul className="divide-y divide-border">
            {options.map((option) => (
              <li
                key={option.bookingId}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div>
                  <p className="font-medium">{option.title}</p>
                  <p className="text-sm text-muted">{option.date}</p>
                </div>
                <form action={action}>
                  {scope(option.attemptId, "redeem")}
                  <input type="hidden" name="bookingId" value={option.bookingId} />
                  <input type="hidden" name="expectedFareCents" value={option.fareCents} />
                  <SubmitButton
                    pendingLabel={t("words.busy.saving")}
                    disabled={pending || balanceCents < option.fareCents}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("divers.tripCredit.apply", {
                      amount: formatMoneyCents(option.fareCents, currency, locale),
                    })}
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t("divers.tripCredit.noEligible")}</p>
        )}
      </div>
    </div>
  );
}
