import { AssistPaused } from "@/components/assists/AssistPaused";
import { PdfDraftButton } from "@/components/assists/PdfDraftButton";
import { getDb } from "@/db/client";
import { assistGate } from "@/features/ai/assists";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { draftWaiverFromPdfAction } from "../assist-actions";

/**
 * "Start from your current waiver" under the release editor (the
 * `waiver-import` assist, ADR 20261018-claude-assists), rendered while the
 * shop's assists are on, and disabled with its day back while this month's
 * allowance is spent. Its own module, apart from the page, because a
 * module that reads assists may not import the waiver records
 * (`check:assist-prompts`).
 */
export async function ReleasePdfDraft({
  shopId,
  fieldId,
  t,
  locale,
}: {
  shopId: string;
  fieldId: string;
  t: StaffTranslator;
  locale: string;
}) {
  const gate = await assistGate(await getDb(), shopId);
  if (!gate.lit) {
    if (!gate.backOn) return null;
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-foreground">{t("assistsFront.waiver.label")}</p>
        <AssistPaused
          label={t("assistsFront.waiver.draft")}
          line={t("assistsFront.pausedUntil", { date: formatCalendarDate(gate.backOn, locale) })}
        />
      </div>
    );
  }
  return (
    <PdfDraftButton
      draft={draftWaiverFromPdfAction}
      fieldId={fieldId}
      words={{
        label: t("assistsFront.waiver.label"),
        hint: t("assistsFront.waiver.hint"),
        draft: t("assistsFront.waiver.draft"),
        drafting: t("assistsFront.waiver.drafting"),
        failed: t("assistsFront.waiver.failed"),
        tooLong: t("assistsFront.waiver.tooLong"),
        leftOutHeading: t("assistsFront.waiver.leftOutHeading"),
        leftOutReason: {
          signature: t("assistsFront.waiver.leftOutReason.signature"),
          medical: t("assistsFront.waiver.leftOutReason.medical"),
        },
      }}
    />
  );
}
