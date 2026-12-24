import type { ReactNode } from "react";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { MedicalQuestion, MedicalQuestionnaire } from "@/lib/waivers/medical";
import type { ShopQuestion } from "@/lib/waivers/waiver-questions";

/** An empty box. Never ticked: this page prints a form, not an answer. */
function Box({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="inline-block size-4 border-2 border-foreground" />
      {label}
    </span>
  );
}

function Line({ label }: { label: string }) {
  return (
    <div className="mt-6 border-b border-foreground pb-1">
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}

function YesNo({ t }: { t: StaffTranslator }) {
  return (
    <span className="flex shrink-0 gap-4 text-sm">
      <Box label={t("waiversStaff.blank.yes")} />
      <Box label={t("waiversStaff.blank.no")} />
    </span>
  );
}

function MedicalRow({
  number,
  question,
  t,
}: {
  number: string;
  question: MedicalQuestion;
  t: StaffTranslator;
}) {
  return (
    <li className="flex break-inside-avoid items-start justify-between gap-4 py-2">
      <p className="min-w-0 text-sm">
        <span className="font-medium">{number}</span> {question.prompt}
      </p>
      <YesNo t={t} />
    </li>
  );
}

function ShopQuestionRow({
  number,
  question,
  t,
}: {
  number: number;
  question: ShopQuestion;
  t: StaffTranslator;
}) {
  let answer: ReactNode;
  if (question.kind === "yes_no") {
    answer = <YesNo t={t} />;
  } else if (question.kind === "choice") {
    answer = (
      <ul className="mt-2 space-y-1 text-sm">
        {(question.options ?? []).map((option) => (
          <li key={option}>
            <Box label={option} />
          </li>
        ))}
      </ul>
    );
  } else {
    answer = <div className="mt-6 border-b border-foreground" />;
  }
  return (
    <li className="break-inside-avoid py-2">
      <div className="flex items-start justify-between gap-4">
        <p className="min-w-0 text-sm">
          <span className="font-medium">{number}.</span> {question.prompt}
        </p>
        {question.kind === "yes_no" ? answer : null}
      </div>
      {question.kind === "yes_no" ? null : answer}
    </li>
  );
}

/**
 * **A release on paper, with nothing answered**: the live
 * release text, the standard medical questionnaire with empty yes/no boxes,
 * the shop's own questions with blanks, and the signature lines, over the
 * version number so a counter's paper can be matched to the version recorded
 * for it. Pure: the page reads, this prints.
 *
 * The release and questionnaire words are the ones divers sign online, in the
 * language they were published in (H-20260730-jurisdiction-waiver-text-medical, H-20260724-current-typed-name-explicit); only the form's furniture is
 * translated.
 */
export function BlankRelease({
  version,
  body,
  questionnaire,
  shopQuestions,
  shopName,
  t,
}: {
  version: number;
  body: string;
  questionnaire: MedicalQuestionnaire;
  shopQuestions: readonly ShopQuestion[];
  shopName: string;
  t: StaffTranslator;
}) {
  const primary = questionnaire.questions.filter((question) => question.section === "primary");
  return (
    <article data-blank-release className="text-foreground">
      {/*
        The version is a table header because a header is the one thing a
        browser repeats at the top of every printed page: a
        signature page parted from page 1 on the counter still names the
        release it belongs to. Layout only, so it is presentation to a screen
        reader; on screen it reads as the line above the release it always was.
      */}
      <table role="presentation" className="w-full border-collapse text-start">
        <thead>
          <tr>
            <th scope="col" className="pb-4 text-start text-sm font-medium text-muted">
              {t("waiversStaff.blank.version", { version: String(version) })}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="align-top font-normal">
              <div className="wrap-anywhere whitespace-pre-wrap text-base leading-7">{body}</div>

              <section className="mt-10 break-before-page">
                <h2 className={SECTION_TITLE_CLASS}>{t("waiversStaff.blank.medicalHeading")}</h2>
                <p className="mt-1 text-sm text-muted">{questionnaire.intro}</p>
                <ol className="mt-3 divide-y divide-border">
                  {primary.map((question, index) => (
                    <MedicalRow
                      key={question.id}
                      number={`${index + 1}.`}
                      question={question}
                      t={t}
                    />
                  ))}
                </ol>
                {(questionnaire.boxes ?? []).map((boxed) => {
                  const parentIndex = primary.findIndex(
                    (question) => question.boxSection === boxed.section,
                  );
                  const items = questionnaire.questions.filter(
                    (question) => question.section === boxed.section,
                  );
                  return (
                    <div key={boxed.section} className="mt-6 break-inside-avoid">
                      <h3 className="text-sm font-semibold">{boxed.title}</h3>
                      <p className="text-xs text-muted">
                        {t("waiversStaff.blank.followUp", { number: String(parentIndex + 1) })}
                      </p>
                      <ol className="mt-1 divide-y divide-border">
                        {items.map((question, index) => (
                          <MedicalRow
                            key={question.id}
                            number={`${index + 1}.`}
                            question={question}
                            t={t}
                          />
                        ))}
                      </ol>
                    </div>
                  );
                })}
              </section>

              {shopQuestions.length > 0 ? (
                <section className="mt-10 break-inside-avoid">
                  <h2 className={SECTION_TITLE_CLASS}>
                    {t("waiversStaff.blank.shopHeading", { shop: shopName })}
                  </h2>
                  <ol className="mt-3 divide-y divide-border">
                    {shopQuestions.map((question, index) => (
                      <ShopQuestionRow
                        key={question.id}
                        number={index + 1}
                        question={question}
                        t={t}
                      />
                    ))}
                  </ol>
                </section>
              ) : null}

              <section className="mt-10 break-inside-avoid">
                <h2 className={SECTION_TITLE_CLASS}>{t("waiversStaff.blank.signatureHeading")}</h2>
                <Line label={t("waiversStaff.blank.printedName")} />
                <Line label={t("waiversStaff.blank.diverSignature")} />
                <Line label={t("waiversStaff.blank.date")} />
                <p className="mt-8 text-sm text-muted">{t("waiversStaff.blank.guardianNote")}</p>
                <Line label={t("waiversStaff.blank.guardianName")} />
                <Line label={t("waiversStaff.blank.guardianSignature")} />
                <Line label={t("waiversStaff.blank.date")} />
              </section>
            </td>
          </tr>
        </tbody>
      </table>
    </article>
  );
}
