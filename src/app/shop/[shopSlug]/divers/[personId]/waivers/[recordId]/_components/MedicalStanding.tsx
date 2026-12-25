import { buttonClass } from "@/components/ui/button";
import type { getSignedWaiverPage } from "@/features/waivers/signed-waiver-page";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { signedWaiverView } from "./signed-waiver-view";

/** What a physician answered, who they were, and the evaluation for a reader who may open it. */
export function MedicalStanding({
  line,
  waiver,
  canOpenEvaluation,
  t,
}: {
  line: ReturnType<typeof signedWaiverView>["medicalLine"];
  waiver: Pick<
    NonNullable<Awaited<ReturnType<typeof getSignedWaiverPage>>>["waiver"],
    | "id"
    | "medicalClearancePhysicianName"
    | "medicalClearanceDocumentOnFile"
    | "medicalClearanceDocumentFromDiver"
  >;
  canOpenEvaluation: boolean;
  t: StaffTranslator;
}) {
  if (!line) return null;
  return (
    <div className={`mb-4 text-sm font-medium ${line.tone}`}>
      <p>{line.text}</p>
      {waiver.medicalClearancePhysicianName ? (
        <p className="mt-1 font-normal text-muted">
          {t("waiversStaff.record.physician", {
            name: waiver.medicalClearancePhysicianName,
          })}
        </p>
      ) : null}
      {canOpenEvaluation && waiver.medicalClearanceDocumentOnFile ? (
        <a
          href={`/api/medical-clearances/${waiver.id}`}
          // An attachment: a new tab keeps this page where it is.
          target="_blank"
          rel="noreferrer"
          // A door, never a fact: the document behind it is not on
          // this paper, and its words would read as one.
          className={buttonClass({
            variant: "link",
            size: "sm",
            flush: true,
          })}
        >
          {t("divers.waiver.openClearanceDocument")}
        </a>
      ) : null}
      {/* Never read as staff-sourced evidence. */}
      {waiver.medicalClearanceDocumentOnFile && waiver.medicalClearanceDocumentFromDiver ? (
        <p className="mt-1 font-normal text-muted">{t("divers.waiver.evaluationFromDiver")}</p>
      ) : null}
    </div>
  );
}
