"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { GROUP_TEXT_MAX } from "@/features/groups/group-forms";
import { type JoinState, joinGroupAction } from "./actions";

/** Name and address: all the shared link asks before the diver's own form. */
export function JoinForm({ token }: { token: string }) {
  const t = useTranslations("groupList.join");
  const tErrors = useTranslations("groupList.errors");
  const tCommon = useTranslations("common");
  const tWords = useTranslations("words");
  const [state, formAction] = useActionState<JoinState, FormData>(
    joinGroupAction.bind(null, token),
    {},
  );
  const formKey = JSON.stringify(state);
  const errorFor = (field: "fullName" | "email") => {
    const code = state.errors?.[field];
    return code ? tErrors(code) : undefined;
  };
  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-5">
      {state.errors ? <FieldErrorFocus key={formKey} /> : null}
      <FormStatus occurrenceKey={formKey}>
        {state.rateLimited ? tCommon("rateLimited") : state.full ? t("full") : null}
      </FormStatus>
      <FieldGrid columns={1} className="gap-y-5">
        <Field label={t("fullName")} error={errorFor("fullName")}>
          <input
            name="fullName"
            required
            maxLength={GROUP_TEXT_MAX}
            autoComplete="name"
            defaultValue={state.values?.fullName}
            className={controlClass}
          />
        </Field>
        <Field label={t("email")} error={errorFor("email")}>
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
      <SubmitButton
        pendingLabel={tWords("busy.saving")}
        className={buttonClass({ variant: "primary" })}
      >
        {t("submit")}
      </SubmitButton>
    </form>
  );
}
