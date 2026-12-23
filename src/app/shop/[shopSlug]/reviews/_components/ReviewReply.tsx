"use client";

import { useActionState, useId, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { textareaClassFor } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_REVIEW_REPLY_LENGTH } from "@/lib/after-the-dive/reviews";
import { type ReviewReplyResult, reviewReplyAction } from "../actions";

/** **The shop's public reply under one published review**. */
export function ReviewReply({
  reviewId,
  reply,
  canReply,
  shopName,
}: {
  reviewId: string;
  reply: string | null;
  canReply: boolean;
  /** Who the reply is signed as. */
  shopName: string;
}) {
  const t = useStaffTranslations();
  const [state, action] = useActionState<ReviewReplyResult, FormData>(reviewReplyAction, null);
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState(false);
  const fieldId = useId();
  // Settled: a successful save or delete closes the editor.
  const [seen, setSeen] = useState<ReviewReplyResult>(null);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) {
      setEditing(false);
      setArmed(false);
    }
  }

  if (!reply && !canReply) return null;

  const status = state ? statusWords(state, t) : null;
  return (
    <div className="mt-2" data-review-reply-staff="">
      {reply && !editing ? (
        <div className="border-s-2 border-border ps-3">
          <p className="text-xs font-medium text-muted">
            {t("reviews.reply.yours", { shop: shopName })}
          </p>
          <p className="mt-0.5 break-words text-sm text-pretty">{reply}</p>
          {canReply ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-3">
              <button
                type="button"
                onClick={() => setEditing(true)}
                className={buttonClass({ variant: "link", size: "sm", flush: true })}
              >
                {t("reviews.reply.edit")}
              </button>
              <form action={action}>
                <input type="hidden" name="reviewId" value={reviewId} />
                <input type="hidden" name="intent" value="delete" />
                {armed ? (
                  <SubmitButton
                    pendingLabel={t("words.busy.saving")}
                    className={buttonClass({ variant: "danger", size: "sm" })}
                  >
                    {t("reviews.reply.deleteConfirm")}
                  </SubmitButton>
                ) : (
                  <button
                    type="button"
                    onClick={() => setArmed(true)}
                    className={buttonClass({ variant: "link", size: "sm", flush: true })}
                  >
                    {t("reviews.reply.delete")}
                  </button>
                )}
              </form>
            </div>
          ) : null}
        </div>
      ) : null}
      {!reply && !editing && canReply ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className={buttonClass({
            variant: "link",
            size: "sm",
            flush: true,
          })}
        >
          {t("reviews.reply.open")}
        </button>
      ) : null}
      {editing && canReply ? (
        <form action={action} className="flex flex-col gap-2">
          <input type="hidden" name="reviewId" value={reviewId} />
          <input type="hidden" name="intent" value="save" />
          <label htmlFor={fieldId} className="text-xs font-medium text-muted">
            {t("reviews.reply.fieldLabel")}
          </label>
          <textarea
            rows={3}
            id={fieldId}
            name="body"
            required
            maxLength={MAX_REVIEW_REPLY_LENGTH}
            defaultValue={reply ?? ""}
            aria-describedby={`${fieldId}-hint`}
            className={textareaClassFor(3)}
          />
          <p id={`${fieldId}-hint`} className="text-xs text-muted">
            {t("reviews.reply.hint", { max: MAX_REVIEW_REPLY_LENGTH })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton
              pendingLabel={t("words.busy.saving")}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("reviews.reply.save")}
            </SubmitButton>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className={buttonClass({ variant: "ghost" })}
            >
              {t("reviews.reply.cancel")}
            </button>
          </div>
        </form>
      ) : null}
      <p
        role="status"
        aria-live="polite"
        className={`text-xs ${state && !state.ok ? "text-danger" : "text-muted"} ${status ? "mt-1" : ""}`}
      >
        {status}
      </p>
    </div>
  );
}

function statusWords(state: NonNullable<ReviewReplyResult>, t: StaffTranslator): string {
  if (state.ok) {
    return state.effect === "replied"
      ? t("reviews.reply.replied")
      : state.effect === "edited"
        ? t("reviews.reply.edited")
        : t("reviews.reply.deleted");
  }
  switch (state.reason) {
    case "not-authorized":
      return t("reviews.reply.notAuthorized");
    case "empty":
      return t("reviews.reply.empty");
    case "too-long":
      return t("reviews.reply.tooLong", { max: MAX_REVIEW_REPLY_LENGTH });
    case "not-answerable":
      return t("reviews.reply.notAnswerable");
    case "error":
      return t("reviews.notice.error");
  }
}
