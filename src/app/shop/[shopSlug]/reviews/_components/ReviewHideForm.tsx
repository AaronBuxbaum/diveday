"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

type ReviewAction = (formData: FormData) => void | Promise<void>;

export function ReviewHideForm({
  reviewId,
  action,
  reasons,
  className = "mt-3",
}: {
  reviewId: string;
  action: ReviewAction;
  reasons: readonly { value: string; label: string }[];
  /** The row's slot decides how wide the picker gets; the form only stacks it. */
  className?: string;
}) {
  const t = useStaffTranslations();
  const [reason, setReason] = useState("");

  return (
    <form action={action} className={`flex flex-col gap-2 ${className}`.trim()}>
      <input type="hidden" name="reviewId" value={reviewId} />
      <input type="hidden" name="publish" value="false" />
      <label className="text-xs font-medium text-muted" htmlFor={`reason-${reviewId}`}>
        {t("reviews.hideReasonLabel")}
      </label>
      <Select
        id={`reason-${reviewId}`}
        name="reason"
        required
        defaultValue=""
        onChange={(event) => setReason(event.target.value)}
        className={controlClass}
      >
        <option value="" disabled>
          {t("reviews.hideReasonPlaceholder")}
        </option>
        {reasons.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      {reason === "other" ? (
        <input
          name="reasonNote"
          type="text"
          maxLength={200}
          required
          aria-label={t("reviews.hideNoteLabel")}
          className={controlClass}
        />
      ) : null}
      <SubmitButton
        pendingLabel={t("words.busy.saving")}
        className={buttonClass({ variant: "secondary" })}
      >
        {t("reviews.hideConfirm")}
      </SubmitButton>
    </form>
  );
}
