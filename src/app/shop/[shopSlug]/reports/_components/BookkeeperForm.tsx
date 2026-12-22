"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldActions, FieldGrid, FormStatus } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { BookkeeperFormState } from "../bookkeeper-actions";

/** The standing line under the field: who set it, when, and whether it is live. */
export type BookkeeperStatus = { tone: "muted" | "warning"; text: string };

/** **"Bookkeeper's email"**: one address, saved in place; empty turns the month-end email off. */
export function BookkeeperForm({
  action,
  current,
  status,
}: {
  action: (state: BookkeeperFormState, formData: FormData) => Promise<BookkeeperFormState>;
  current: string | null;
  status: BookkeeperStatus | null;
}) {
  const idle: BookkeeperFormState = { status: "idle" };
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(action, idle);
  const answer =
    state.status === "saved"
      ? { tone: "success" as const, text: t("reports.bookkeeper.saved") }
      : state.status === "cleared"
        ? { tone: "success" as const, text: t("reports.bookkeeper.cleared") }
        : state.status === "invalid"
          ? { tone: "danger" as const, text: t("reports.bookkeeper.invalid") }
          : state.status === "confirmation-sent"
            ? { tone: "success" as const, text: t("reports.bookkeeper.confirmationSent") }
            : state.status === "confirmation-not-sent"
              ? { tone: "warning" as const, text: t("reports.bookkeeper.confirmationNotSent") }
              : null;
  return (
    <FieldGrid as="form" columns={1} action={formAction} className="max-w-xl">
      <Field
        label={t("reports.bookkeeper.label")}
        description={t("reports.bookkeeper.description")}
        hint={t("settings.main.optionalHint")}
      >
        <input
          type="email"
          name="email"
          autoComplete="off"
          defaultValue={current ?? ""}
          className={controlClass}
        />
      </Field>
      <FieldActions>
        <SubmitButton
          pendingLabel={t("words.busy.saving")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("reports.bookkeeper.save")}
        </SubmitButton>
        {answer ? <FormStatus tone={answer.tone}>{answer.text}</FormStatus> : null}
      </FieldActions>
      {!answer && status ? (
        <p
          className={`text-sm ${status.tone === "warning" ? "text-warning-strong" : "text-muted"}`}
        >
          {status.text}
        </p>
      ) : null}
    </FieldGrid>
  );
}
