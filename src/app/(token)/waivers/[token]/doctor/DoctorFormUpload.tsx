"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useActionState, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { Field } from "@/components/ui/form";
import { MAX_IMAGE_BYTES, MAX_IMAGE_MB } from "@/lib/platform/image-limits";
import type { DoctorFormState } from "./doctor-core";

const IDLE: DoctorFormState = { status: "idle" };

/**
 * **Send the signed doctor's form from the doctor's page** (ADR 20261024-diver-sent-doctors-form).
 * One file, a photo or a PDF; the action
 * stores it privately for the shop's staff and answers with an outcome only.
 * Once the shop has a form the section says so and offers nothing more, so a
 * forwarded copy of the link cannot replace it. This is the screen's; the
 * page's sheet prints the other ways back on its own (`DoctorReferralSheet`).
 */
export function DoctorFormUpload({
  action,
  fallback,
}: {
  /** The send, bound by the page to its own door's credential. */
  action: (previous: DoctorFormState, formData: FormData) => Promise<DoctorFormState>;
  /** The shop's email or counter, under the picker until a form is sent. */
  fallback: ReactNode;
}) {
  const t = useTranslations("waiver.doctor");
  const words = useTranslations("words");
  const [state, formAction] = useActionState(action, IDLE);
  const [picked, setPicked] = useState<string | null>(null);
  const [tooBig, setTooBig] = useState(false);

  if (state.status === "sent") {
    return <p className="mt-3 text-base text-foreground">{t("formSent")}</p>;
  }
  if (state.status === "closed") {
    return <p className="mt-3 text-base text-muted">{t("unlockClosed")}</p>;
  }

  const refusal = tooBig
    ? t("formInvalid", { mb: MAX_IMAGE_MB })
    : state.status === "invalid"
      ? t("formInvalid", { mb: MAX_IMAGE_MB })
      : state.status === "rate"
        ? t("formRate")
        : state.status === "unavailable"
          ? t("formUnavailable")
          : undefined;

  return (
    <>
      <form action={formAction} className="mt-4 flex flex-wrap items-end gap-3">
        <Field label={t("formLabel")} error={refusal} htmlFor="doctorForm" className="min-w-56">
          {/* The clearance control's file picker, for the same reason: a bare
            `<input type="file">` speaks the device's language, not the
            page's. `sr-only`, never `hidden`, so the browser can focus it. */}
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={buttonClass({
                variant: "secondary",
                className: "cursor-pointer has-[:focus-visible]:focus-ring",
              })}
            >
              {picked ? t("formChooseAnother") : t("formChoose")}
              <input
                id="doctorForm"
                type="file"
                name="doctorForm"
                required
                accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  // Refused here as well as by the action, so a file over the
                  // cap is never uploaded only to be turned away.
                  const over = Boolean(file && file.size > MAX_IMAGE_BYTES);
                  if (over) event.target.value = "";
                  setTooBig(over);
                  setPicked(over ? null : (file?.name ?? null));
                }}
                className="sr-only"
              />
            </label>
            {picked ? <span className="min-w-0 truncate text-sm text-muted">{picked}</span> : null}
          </div>
        </Field>
        <SubmitButton
          pendingLabel={words("busy.sending")}
          className={buttonClass({ variant: "primary" })}
        >
          {t("formSubmit")}
        </SubmitButton>
      </form>
      {fallback}
    </>
  );
}
