"use client";

import { useActionState, useState, useTransition } from "react";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { requestElearningPage, useCertCheckExtension } from "@/components/useCertCheckExtension";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { ElearningQuery } from "@/lib/training/elearning-check";
import type { ElearningCheckResult } from "../elearning-actions";

/**
 * **"Check eLearning with PADI", beside a course student's materials tick**
 * (H-20261008-padi-elearning-check).
 *
 * Drawn only when the DiveDay browser extension is in this browser: without it
 * there is nothing to press, and the materials tick beside it is the whole
 * story, as it was. The extension looks the student up on the PADI Pros' Site
 * in the background, in the staffer's own signed-in browser, and hands back
 * the page's text; `elearningCheckAction` decides on the server whether it
 * shows this course finished and ticks the materials if it does. Every other
 * answer writes nothing and says what PADI's page showed.
 *
 * It stays mounted once the tick lands, drawing only the toast, because the
 * toast's Undo has to outlive the re-render that settles the row.
 */
export function ElearningCheck({
  query,
  bookingId,
  materialsDone,
  action,
  offNote,
}: {
  /** What the extension searches for, or null when this seat cannot be checked. */
  query: ElearningQuery | null;
  bookingId: string;
  materialsDone: boolean;
  /** `elearningCheckAction` bound to this shop and departure, on the server. */
  action: (previous: ElearningCheckResult, formData: FormData) => Promise<ElearningCheckResult>;
  /**
   * "PADI checks are off for this shop…": said beside the tick when the extension is here but the
   * shop's switch keeps PADI's eLearning check off (H-20261014-padi-divechek).
   */
  offNote?: string | null;
}) {
  const t = useStaffTranslations();
  const hasExtension = useCertCheckExtension();
  const [result, formAction, judging] = useActionState(action, null);
  const [asking, setAsking] = useState(false);
  const [extensionFailed, setExtensionFailed] = useState<"signed_out" | "other" | null>(null);
  const [, startTransition] = useTransition();
  if (!hasExtension) return null;
  if (!query) {
    return offNote && !materialsDone ? (
      <span className="mt-2 block text-sm text-muted">{offNote}</span>
    ) : null;
  }
  const busy = asking || judging;

  async function check() {
    if (!query) return;
    setAsking(true);
    setExtensionFailed(null);
    const reply = await requestElearningPage(query);
    setAsking(false);
    if (!reply.ok) {
      setExtensionFailed(reply.reason === "signed_out" ? "signed_out" : "other");
      return;
    }
    const formData = new FormData();
    formData.set("bookingId", bookingId);
    formData.set("pageText", reply.pageText);
    startTransition(() => formAction(formData));
  }

  const undo = result?.ok && result.verdict === "complete" ? result.undo : undefined;
  const outcome = extensionFailed
    ? extensionFailed === "signed_out"
      ? t("trips.roster.elearningCheck.signedOut")
      : t("trips.roster.elearningCheck.unreadable")
    : !result
      ? null
      : !result.ok
        ? t("trips.roster.elearningCheck.failed")
        : result.verdict === "not_complete"
          ? t("trips.roster.elearningCheck.notComplete")
          : result.verdict === "no_record"
            ? t("trips.roster.elearningCheck.noRecord")
            : result.verdict === "unreadable"
              ? t("trips.roster.elearningCheck.unreadable")
              : result.verdict === "already_done"
                ? t("trips.roster.elearningCheck.alreadyDone")
                : null;

  return (
    <>
      {materialsDone && outcome ? (
        // The materials read as done, so the button is gone; a no-op Undo still says why.
        <span className="mt-2 block">
          <FormStatus tone="warning">{outcome}</FormStatus>
        </span>
      ) : null}
      {materialsDone ? null : (
        <div className="mt-2">
          <TapButton
            onClick={check}
            disabled={busy}
            aria-busy={busy}
            className={buttonClass({
              variant: "link",
              size: "sm",
              flush: true,
              className: "disabled:cursor-progress disabled:opacity-70",
            })}
          >
            {busy
              ? t("trips.roster.elearningCheck.checking")
              : t("trips.roster.elearningCheck.check")}
          </TapButton>
          {outcome ? (
            <span className="mt-1 block">
              <FormStatus tone={result && !result.ok ? "danger" : "warning"}>{outcome}</FormStatus>
              {result?.ok && result.verdict === "not_complete" ? (
                <span className="mt-1 block text-sm italic">{result.evidence}</span>
              ) : null}
            </span>
          ) : null}
        </div>
      )}
      {undo ? (
        <UndoToast
          message={t("trips.roster.elearningCheck.complete")}
          action={formAction}
          fields={{ bookingId: undo.bookingId, markedAt: undo.markedAt, intent: "undo" }}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : null}
    </>
  );
}
