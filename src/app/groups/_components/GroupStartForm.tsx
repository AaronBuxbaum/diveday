"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useActionState } from "react";
import { DetectTimezone } from "@/components/DetectTimezone";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { controlClass, DateField, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { GROUP_PLACE_MAX, GROUP_TEXT_MAX, type StartField } from "@/features/groups/group-forms";
import { type GroupStartState, startGroupListAction } from "../actions";

/** The trip leader's start form. */
export function GroupStartForm({
  timezoneOptions,
  defaultTimeZone,
  minDate,
}: {
  /** The picker's `<optgroup>`s, drawn on the server. */
  timezoneOptions: ReactNode;
  defaultTimeZone: string;
  /** Today, so the date picker starts at the first day a trip can be. */
  minDate: string;
}) {
  const t = useTranslations("groupList.start");
  const tAll = useTranslations();
  const tCommon = useTranslations("common");
  const tWords = useTranslations("words");
  const [state, formAction] = useActionState<GroupStartState, FormData>(startGroupListAction, {});
  const values = state.values ?? {};
  const errorFor = (field: StartField) => {
    const code = state.errors?.[field];
    return code ? tAll(`groupList.errors.${code}`) : undefined;
  };
  const formKey = JSON.stringify(state);
  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-5">
      {state.errors ? <FieldErrorFocus key={formKey} /> : null}
      <FormStatus occurrenceKey={formKey}>
        {state.rateLimited ? tCommon("rateLimited") : null}
      </FormStatus>
      <FieldGrid columns={1} className="gap-y-5">
        <Field label={t("name")} error={errorFor("name")}>
          <input
            name="name"
            required
            maxLength={GROUP_TEXT_MAX}
            placeholder={t("namePlaceholder")}
            defaultValue={values.name}
            className={controlClass}
          />
        </Field>
        <Field label={t("leaderName")} error={errorFor("leaderName")}>
          <input
            name="leaderName"
            required
            maxLength={GROUP_TEXT_MAX}
            autoComplete="name"
            defaultValue={values.leaderName}
            className={controlClass}
          />
        </Field>
        <Field label={t("leaderEmail")} error={errorFor("leaderEmail")}>
          <input
            name="leaderEmail"
            type="email"
            required
            autoComplete="email"
            defaultValue={values.leaderEmail}
            className={controlClass}
          />
        </Field>
        <Field label={t("tripDate")} error={errorFor("tripDate")}>
          <DateField name="tripDate" required min={minDate} defaultValue={values.tripDate} />
        </Field>
        <Field label={t("timeZone")} error={errorFor("timeZone")}>
          <Select
            id="group-timezone"
            name="timeZone"
            required
            defaultValue={values.timeZone || defaultTimeZone}
            className={controlClass}
          >
            {timezoneOptions}
          </Select>
        </Field>
        <DetectTimezone
          selectId="group-timezone"
          detect={!values.timeZone}
          untouchedValue={values.timeZone || defaultTimeZone}
        />
        <Field label={t("place")} error={errorFor("place")}>
          <input
            name="place"
            required
            maxLength={GROUP_PLACE_MAX}
            placeholder={t("placePlaceholder")}
            defaultValue={values.place}
            className={controlClass}
          />
        </Field>
        <Field label={t("boatName")} hint={tCommon("optional")}>
          <input
            name="boatName"
            maxLength={GROUP_TEXT_MAX}
            defaultValue={values.boatName}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <SubmitButton
        pendingLabel={tWords("busy.sending")}
        className={buttonClass({ variant: "primary" })}
      >
        {t("submit")}
      </SubmitButton>
    </form>
  );
}
