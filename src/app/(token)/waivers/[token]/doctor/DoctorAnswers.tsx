"use client";

import { useTranslations } from "next-intl";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DateField, Field } from "@/components/ui/form";
import { useDoctorUnlock } from "./DoctorPaper";

/**
 * **The doctor's page's answers, behind the diver's date of birth** (security
 * review of layer r5-3, F1). The page itself renders neither the date nor the
 * answers; the action hands back the published prompts once the date matches,
 * and they live only in this render, so a reload, a forwarded link or a
 * printed footer shows the locked form again. Once unlocked they go to the
 * page's sheet as well (`DoctorPaper`), so printing after unlocking prints
 * them, which is the point; nothing here is ever printed itself.
 */
export function DoctorAnswers() {
  const t = useTranslations("waiver.doctor");
  const { state, submit } = useDoctorUnlock();

  if (state.status === "open") {
    return (
      <>
        <ul className="mt-3 flex flex-col gap-3" data-testid="doctor-referral-items">
          {state.items.map((item) => (
            <li key={item.label} className="text-base text-foreground">
              <span className="font-semibold">{item.label}</span>
              <span lang="en" className="mt-0.5 block">
                {item.prompt}
              </span>
            </li>
          ))}
        </ul>
        {state.source ? <p className="mt-3 text-sm text-muted">{state.source}</p> : null}
        <p className="mt-3 text-base text-muted">{t("answersNote")}</p>
      </>
    );
  }

  if (state.status === "whole")
    return <p className="mt-3 text-base text-muted">{t("answersWhole")}</p>;

  const refusal =
    state.status === "mismatch"
      ? t("unlockMismatch")
      : state.status === "rate"
        ? t("unlockRate")
        : state.status === "closed"
          ? t("unlockClosed")
          : undefined;

  return (
    <>
      <p className="mt-3 text-base text-muted">{t("answersLocked")}</p>
      <form action={submit} className="mt-4 flex flex-wrap items-end gap-3">
        <Field label={t("birthdateLabel")} error={refusal} className="min-w-56">
          <DateField name="birthdate" required autoComplete="bday" />
        </Field>
        <SubmitButton
          pendingLabel={t("unlocking")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("unlock")}
        </SubmitButton>
      </form>
    </>
  );
}
