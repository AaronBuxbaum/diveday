"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { CardKind } from "@/lib/certifications/card-kinds";
import type { MarkCertifiedResult } from "../card-actions";

function refusalText(result: MarkCertifiedResult, t: StaffTranslator): string | undefined {
  if (!result || result.ok) return undefined;
  if (result.reason === "sighting-required") return t("divers.notices.cardSightingRequired");
  if (result.reason === "duplicate-card") return t("divers.notices.duplicateCard");
  if (result.reason === "not-undoable") return t("divers.notices.cardUndoFailed");
  return t("divers.notices.invalid");
}

/**
 * Row-local Mark certified control. Keep it mounted after the action settles
 * so its Undo toast remains available. Cards requiring a sighting use another
 * control and are refused server-side here.
 */
export function MarkCertifiedControl({
  action,
  certificationId,
  cardType,
  state,
}: {
  /** `markCertifiedAction` bound to this shop and diver, on the server. */
  action: (previous: MarkCertifiedResult, formData: FormData) => Promise<MarkCertifiedResult>;
  certificationId: string;
  cardType: CardKind;
  /**
   * What this row is offering: promoting a pending card, confirming an
   * imported one, or — once it is settled — nothing but the toast.
   */
  state: "pending" | "confirm" | "settled";
}) {
  const t = useStaffTranslations();
  const [result, formAction] = useActionState(action, null);
  const refusal = refusalText(result, t);
  const undo = result?.ok && result.effect !== "undone" ? result.undo : undefined;

  return (
    <>
      {state === "settled" ? null : (
        <form action={formAction} data-mark-certified={certificationId}>
          <input type="hidden" name="certificationId" value={certificationId} />
          <input type="hidden" name="cardType" value={cardType} />
          <SubmitButton
            pendingLabel={
              state === "confirm"
                ? t("words.busy.confirming")
                : t("divers.certifications.markingCertified")
            }
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {state === "confirm"
              ? t("divers.certifications.confirmCard")
              : t("divers.certifications.markCertified")}
          </SubmitButton>
        </form>
      )}
      {/* A success needs no sentence — the row's own status mark changed. Only
          a refusal does, and it belongs on the row it is about. */}
      {refusal ? (
        <FormStatus tone="danger" className="basis-full">
          {refusal}
        </FormStatus>
      ) : null}
      {undo ? (
        /* Undo posts back through the same action, so putting the card back
           lands in this row's own status region rather than anywhere else. */
        <UndoToast
          message={
            result?.ok && result.effect === "confirmed"
              ? t("divers.notices.cardConfirmedToast")
              : t("divers.notices.cardCertifiedToast")
          }
          action={formAction}
          fields={{
            certificationId: undo.certificationId,
            cardType: undo.cardType,
            reviewedAt: undo.reviewedAt,
            intent: "undo",
          }}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : null}
    </>
  );
}
