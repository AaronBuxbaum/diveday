import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { DIVER_LOCALES } from "@/i18n/settings";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { questionnaireForJurisdiction } from "@/lib/waivers/medical";
import { parseHealthWords } from "@/lib/waivers/waiver-questions";

/**
 * The health words a prompt is warned about, from every locale's bundle: a
 * prompt may be written in either language whatever the reader's is.
 */
export function shopQuestionHealthWords(): string[] {
  return [
    ...new Set(
      DIVER_LOCALES.flatMap((bundle) =>
        parseHealthWords(staffTranslator(bundle)("waiversStaff.questions.healthWords")),
      ),
    ),
  ];
}

/**
 * The standard medical questionnaire, collapsed and read-only, above "Your questions" (glossary
 * *Shop question*), so a shop sees what is already asked and does not rebuild it. The editor itself
 * is drawn by `ReleaseForm`, which owns the form a refusal hands back to.
 */
export function StandardQuestionnaire({
  jurisdiction,
  t,
}: {
  jurisdiction: Parameters<typeof questionnaireForJurisdiction>[0];
  t: StaffTranslator;
}) {
  const questionnaire = questionnaireForJurisdiction(jurisdiction);
  return (
    <details className="group/medical rounded-lg border border-border px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        {t("waiversStaff.questions.standardSummary")}
        <DisclosureCaret className="group-open/medical:rotate-90" />
      </summary>
      <p className="mt-2 text-sm text-muted">{t("waiversStaff.questions.standardStays")}</p>
      <ul className="mt-2 list-disc space-y-1 ps-5 text-sm text-muted">
        {questionnaire.questions
          .filter((question) => question.section === "primary")
          .map((question) => (
            <li key={question.id}>{question.prompt}</li>
          ))}
      </ul>
    </details>
  );
}
