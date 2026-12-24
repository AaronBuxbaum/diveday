"use client";

import { type ReactNode, useActionState } from "react";
import { DetectTimezone } from "@/components/DetectTimezone";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { controlClass, DateField, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { GROUP_PLACE_MAX, GROUP_TEXT_MAX, type StartField } from "@/features/groups/group-forms";
import { type GroupStartState, startGroupListAction } from "../actions";

/** Every word the form shows, resolved on the server in the reader's language. */
export type GroupStartWords = {
  // copy-type-ok: there when the rule was set
  name: string;
  // copy-type-ok: there when the rule was set
  namePlaceholder: string;
  // copy-type-ok: there when the rule was set
  leaderName: string;
  // copy-type-ok: there when the rule was set
  leaderEmail: string;
  // copy-type-ok: there when the rule was set
  tripDate: string;
  // copy-type-ok: there when the rule was set
  timeZone: string;
  // copy-type-ok: there when the rule was set
  place: string;
  // copy-type-ok: there when the rule was set
  placePlaceholder: string;
  // copy-type-ok: there when the rule was set
  boatName: string;
  // copy-type-ok: there when the rule was set
  optional: string;
  // copy-type-ok: there when the rule was set
  submit: string;
  // copy-type-ok: there when the rule was set
  sending: string;
  // copy-type-ok: there when the rule was set
  errors: { required: string; invalid: string; email: string; past: string };
  // copy-type-ok: there when the rule was set
  rateLimited: string;
};

/** The trip leader's start form. */
export function GroupStartForm({
  words,
  timezoneOptions,
  defaultTimeZone,
  minDate,
}: {
  words: GroupStartWords;
  /** The picker's `<optgroup>`s, drawn on the server. */
  timezoneOptions: ReactNode;
  defaultTimeZone: string;
  /** Today, so the date picker starts at the first day a trip can be. */
  minDate: string;
}) {
  const [state, formAction] = useActionState<GroupStartState, FormData>(startGroupListAction, {});
  const values = state.values ?? {};
  const errorFor = (field: StartField) => {
    const code = state.errors?.[field];
    return code ? words.errors[code] : undefined;
  };
  const formKey = JSON.stringify(state);
  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-5">
      {state.errors ? <FieldErrorFocus key={formKey} /> : null}
      <FormStatus occurrenceKey={formKey}>
        {state.rateLimited ? words.rateLimited : null}
      </FormStatus>
      <FieldGrid columns={1} className="gap-y-5">
        <Field label={words.name} error={errorFor("name")}>
          <input
            name="name"
            required
            maxLength={GROUP_TEXT_MAX}
            placeholder={words.namePlaceholder}
            defaultValue={values.name}
            className={controlClass}
          />
        </Field>
        <Field label={words.leaderName} error={errorFor("leaderName")}>
          <input
            name="leaderName"
            required
            maxLength={GROUP_TEXT_MAX}
            autoComplete="name"
            defaultValue={values.leaderName}
            className={controlClass}
          />
        </Field>
        <Field label={words.leaderEmail} error={errorFor("leaderEmail")}>
          <input
            name="leaderEmail"
            type="email"
            required
            autoComplete="email"
            defaultValue={values.leaderEmail}
            className={controlClass}
          />
        </Field>
        <Field label={words.tripDate} error={errorFor("tripDate")}>
          <DateField name="tripDate" required min={minDate} defaultValue={values.tripDate} />
        </Field>
        <Field label={words.timeZone} error={errorFor("timeZone")}>
          <select
            id="group-timezone"
            name="timeZone"
            required
            defaultValue={values.timeZone || defaultTimeZone}
            className={controlClass}
          >
            {timezoneOptions}
          </select>
        </Field>
        <DetectTimezone
          selectId="group-timezone"
          detect={!values.timeZone}
          untouchedValue={values.timeZone || defaultTimeZone}
        />
        <Field label={words.place} error={errorFor("place")}>
          <input
            name="place"
            required
            maxLength={GROUP_PLACE_MAX}
            placeholder={words.placePlaceholder}
            defaultValue={values.place}
            className={controlClass}
          />
        </Field>
        <Field label={words.boatName} hint={words.optional}>
          <input
            name="boatName"
            maxLength={GROUP_TEXT_MAX}
            defaultValue={values.boatName}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <SubmitButton pendingLabel={words.sending} className={buttonClass({ variant: "primary" })}>
        {words.submit}
      </SubmitButton>
    </form>
  );
}
