"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { GROUP_TEXT_MAX } from "@/features/groups/group-forms";
import { type JoinState, joinGroupAction } from "./actions";

export type JoinWords = {
  // copy-type-ok: there when the rule was set
  fullName: string;
  // copy-type-ok: there when the rule was set
  email: string;
  // copy-type-ok: there when the rule was set
  submit: string;
  // copy-type-ok: there when the rule was set
  sending: string;
  // copy-type-ok: there when the rule was set
  errors: { required: string; invalid: string; email: string; past: string };
  // copy-type-ok: there when the rule was set
  rateLimited: string;
  // copy-type-ok: there when the rule was set
  full: string;
};

/** Name and address: all the shared link asks before the diver's own form. */
export function JoinForm({ token, words }: { token: string; words: JoinWords }) {
  const [state, formAction] = useActionState<JoinState, FormData>(
    joinGroupAction.bind(null, token),
    {},
  );
  const formKey = JSON.stringify(state);
  const errorFor = (field: "fullName" | "email") => {
    const code = state.errors?.[field];
    return code ? words.errors[code] : undefined;
  };
  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-5">
      {state.errors ? <FieldErrorFocus key={formKey} /> : null}
      <FormStatus occurrenceKey={formKey}>
        {state.rateLimited ? words.rateLimited : state.full ? words.full : null}
      </FormStatus>
      <FieldGrid columns={1} className="gap-y-5">
        <Field label={words.fullName} error={errorFor("fullName")}>
          <input
            name="fullName"
            required
            maxLength={GROUP_TEXT_MAX}
            autoComplete="name"
            defaultValue={state.values?.fullName}
            className={controlClass}
          />
        </Field>
        <Field label={words.email} error={errorFor("email")}>
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={state.values?.email}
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
