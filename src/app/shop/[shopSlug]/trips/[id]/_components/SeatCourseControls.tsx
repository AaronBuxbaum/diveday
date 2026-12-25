import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid, textareaClassFor } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { ReferralPaper } from "@/features/training/referral-student";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { CardKind } from "@/lib/certifications/card-kinds";
import type { ProcessingQuery } from "@/lib/certifications/cert-check-extension";
import {
  CERTIFICATION_LEVELS,
  type CertificationLevel,
} from "@/lib/certifications/certification-levels";
import { DIVE_SPECIALTIES } from "@/lib/certifications/certification-options";
import { ElearningCodeControl } from "./ElearningCodeControl";
import { ProcessWithAgency } from "./ProcessWithAgency";

/** A referral student's line and its two papers, worded by the row. */
export type ReferralControls = {
  /** "Referral student: theory and pool done elsewhere · marked Nov 5". */
  markedLine: string;
  papers: { paper: ReferralPaper; label: string; doneLine: string | null }[];
};

type CourseStep = { title: string; doneLine: string | null };

type ProcessedCard = {
  kind: CardKind;
  certificationId: string;
  agency: string;
  doneLine: string | null;
  processing: ProcessingQuery | null;
};

/** The course session's two acts of teaching: certify this student, and what they do next. */
export function SeatCourseControls({
  bookingId,
  personId,
  t,
  certifyDiverAction,
  certifyDefaultLevel,
  saveCourseNextStepAction,
  nextStep,
  setCourseMaterialsDoneAction,
  setCourseStepDoneAction,
  progress = [],
  setElearningCodeAction,
  elearningCode = null,
  materialsDoneLine,
  certifyMaterialsNote = null,
  markCardProcessedAction,
  processedCard = null,
  referralStudentAction,
  referral = null,
}: {
  bookingId: string;
  personId: string;
  t: StaffTranslator;
  certifyDiverAction?: (formData: FormData) => void;
  certifyDefaultLevel: CertificationLevel | null;
  saveCourseNextStepAction?: (formData: FormData) => void;
  nextStep: string;
  setCourseMaterialsDoneAction?: (formData: FormData) => void;
  /** Tick one outline step done, or take it back (ADR 20261120-course-session-progress). */
  setCourseStepDoneAction?: (formData: FormData) => void;
  /** The course outline's steps for this student, each with "Nov 5 · Ana" once ticked. */
  progress?: readonly CourseStep[];
  /** Hand a student an eLearning code, or take it back (ADR 20261120-course-elearning-codes). */
  setElearningCodeAction?: (formData: FormData) => void;
  /** The code this seat holds, and how many the course has left. */
  elearningCode?: { code: string | null; left: number } | null;
  /** "Materials done · Oct 7" once ticked; null while they are not. */
  materialsDoneLine: string | null;
  /** The neutral line beside Certify when the course has materials nobody has marked done. */
  certifyMaterialsNote?: string | null;
  /** Tick the card this session issued processed with its agency. */
  markCardProcessedAction?: (formData: FormData) => void;
  /** The card Certify issued here: its agency's name, and "Processed with PADI · Oct 25" once ticked. */
  processedCard?: ProcessedCard | null;
  /** Mark a referral student or tick a paper; only on a course session. */
  referralStudentAction?: (formData: FormData) => void;
  /** Null while the seat is not a referral. */
  referral?: ReferralControls | null;
}) {
  return (
    <>
      {/* The learning-materials tick (ADR 20261008-course-learning-materials):
          one tap, and the same tap takes it back. The state is the name
          line's capsule and the date line here, so the button only names
          what it will do. */}
      {setCourseMaterialsDoneAction ? (
        <MaterialsTick
          action={setCourseMaterialsDoneAction}
          bookingId={bookingId}
          doneLine={materialsDoneLine}
          t={t}
        />
      ) : null}

      {/* **Course progress** (ADR 20261120-course-session-progress): which sessions of the
          outline this student has been through, carried across the course's departures. The
          shop's own word; nothing in boarding or Certify reads it. */}
      {setCourseStepDoneAction && progress.length > 0 ? (
        <CourseProgress
          action={setCourseStepDoneAction}
          bookingId={bookingId}
          progress={progress}
          t={t}
        />
      ) : null}

      {setElearningCodeAction && elearningCode ? (
        <ElearningCodeControl
          action={setElearningCodeAction}
          bookingId={bookingId}
          elearningCode={elearningCode}
          t={t}
        />
      ) : null}

      {referralStudentAction ? (
        <ReferralStudentControls
          action={referralStudentAction}
          bookingId={bookingId}
          referral={referral}
          t={t}
        />
      ) : null}

      {certifyDiverAction ? (
        <CertifyDiver
          action={certifyDiverAction}
          seat={{ bookingId, personId }}
          defaultLevel={certifyDefaultLevel}
          materialsNote={certifyMaterialsNote}
          t={t}
        />
      ) : null}

      {markCardProcessedAction && processedCard?.processing ? (
        <ProcessWithAgency
          query={processedCard.processing}
          certificationId={processedCard.certificationId}
          agency={processedCard.agency}
        />
      ) : null}

      {markCardProcessedAction && processedCard ? (
        <ProcessedCardTick action={markCardProcessedAction} card={processedCard} t={t} />
      ) : null}

      {saveCourseNextStepAction ? (
        <NextStepNote
          action={saveCourseNextStepAction}
          bookingId={bookingId}
          nextStep={nextStep}
          t={t}
        />
      ) : null}
    </>
  );
}

function MaterialsTick({
  action,
  bookingId,
  doneLine,
  t,
}: {
  action: (formData: FormData) => void;
  bookingId: string;
  doneLine: string | null;
  t: StaffTranslator;
}) {
  return (
    <form action={action} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="done" value={doneLine ? "false" : "true"} />
      {doneLine ? <span className="text-sm text-muted">{doneLine}</span> : null}
      <SubmitButton
        pendingLabel={t("words.busy.saving")}
        className={
          doneLine
            ? buttonClass({ variant: "link", size: "sm", flush: true })
            : buttonClass({ variant: "secondary", size: "sm" })
        }
      >
        {doneLine ? t("trips.roster.materialsMarkNotDone") : t("trips.roster.materialsMarkDone")}
      </SubmitButton>
    </form>
  );
}

function CourseProgress({
  action,
  bookingId,
  progress,
  t,
}: {
  action: (formData: FormData) => void;
  bookingId: string;
  progress: readonly CourseStep[];
  t: StaffTranslator;
}) {
  return (
    <details className="mt-3">
      <summary
        className={buttonClass({
          variant: "secondary",
          size: "sm",
          className: "cursor-pointer list-none",
        })}
      >
        {t("trips.roster.progressSummary", {
          done: progress.filter((step) => step.doneLine).length,
          total: progress.length,
        })}
      </summary>
      <ul className="mt-2 space-y-1 text-sm">
        {progress.map(({ title, doneLine }) => (
          <li key={title}>
            <form action={action} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <input type="hidden" name="bookingId" value={bookingId} />
              <input type="hidden" name="step" value={title} />
              <input type="hidden" name="done" value={doneLine ? "false" : "true"} />
              <span className={doneLine ? "text-muted" : "font-medium"}>{title}</span>
              {doneLine ? <span className="text-muted">{doneLine}</span> : null}
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "link", size: "sm", flush: true })}
              >
                {doneLine ? t("trips.roster.progressUndo") : t("trips.roster.progressMark")}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </details>
  );
}

function CertifyDiver({
  action,
  seat,
  defaultLevel,
  materialsNote,
  t,
}: {
  action: (formData: FormData) => void;
  seat: { bookingId: string; personId: string };
  defaultLevel: CertificationLevel | null;
  materialsNote: string | null;
  t: StaffTranslator;
}) {
  return (
    <details className="mt-3">
      <summary
        className={buttonClass({
          variant: "secondary",
          size: "sm",
          className: "cursor-pointer list-none",
        })}
      >
        {t("trips.roster.certifyDiver")}
      </summary>
      <FieldGrid as="form" action={action} columns={1} className="mt-2 gap-y-3 sm:w-72">
        <input type="hidden" name="bookingId" value={seat.bookingId} />
        <input type="hidden" name="personId" value={seat.personId} />
        {materialsNote ? <p className="text-sm text-muted">{materialsNote}</p> : null}
        <Field
          label={t("trips.roster.certifyLevel")}
          description={t("trips.roster.certifyLevelHint")}
        >
          <Select name="award" required className={controlClass} defaultValue={defaultLevel ?? ""}>
            <option value="" disabled>
              {t("trips.roster.certifyChoose")}
            </option>
            <optgroup label={t("trips.roster.certifyLevelGroup")}>
              {CERTIFICATION_LEVELS.map((value) => (
                <option key={value} value={value}>
                  {t(`shared.readiness.certificationLevels.${value}`)}
                </option>
              ))}
            </optgroup>
            <optgroup label={t("trips.roster.certifySpecialtyGroup")}>
              {DIVE_SPECIALTIES.map((value) => (
                <option key={value} value={value}>
                  {t(`shared.readiness.specialties.${value}`)}
                </option>
              ))}
              <option value="nitrox">{t("trips.roster.certifyNitrox")}</option>
            </optgroup>
          </Select>
        </Field>
        <SubmitButton
          pendingLabel={t("trips.roster.certifying")}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.roster.certifyConfirm")}
        </SubmitButton>
      </FieldGrid>
    </details>
  );
}

function ProcessedCardTick({
  action,
  card,
  t,
}: {
  action: (formData: FormData) => void;
  card: ProcessedCard;
  t: StaffTranslator;
}) {
  return (
    <form
      data-mark-processed={card.certificationId}
      action={action}
      className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1"
    >
      <input type="hidden" name="cardKind" value={card.kind} />
      <input type="hidden" name="certificationId" value={card.certificationId} />
      <input type="hidden" name="done" value={card.doneLine ? "false" : "true"} />
      {card.doneLine ? <span className="text-sm text-muted">{card.doneLine}</span> : null}
      <SubmitButton
        pendingLabel={t("words.busy.saving")}
        className={
          card.doneLine
            ? buttonClass({ variant: "link", size: "sm", flush: true })
            : buttonClass({ variant: "secondary", size: "sm" })
        }
      >
        {card.doneLine
          ? t("trips.roster.processedUndo")
          : t("trips.roster.processedMark", { agency: card.agency })}
      </SubmitButton>
    </form>
  );
}

function NextStepNote({
  action,
  bookingId,
  nextStep,
  t,
}: {
  action: (formData: FormData) => void;
  bookingId: string;
  nextStep: string;
  t: StaffTranslator;
}) {
  return (
    <details className="mt-3">
      <summary
        className={buttonClass({
          variant: "secondary",
          size: "sm",
          className: "cursor-pointer list-none",
        })}
      >
        {t("trips.roster.nextStepSummary")}
      </summary>
      <FieldGrid as="form" action={action} columns={1} className="mt-2 gap-y-3 sm:w-72">
        <input type="hidden" name="bookingId" value={bookingId} />
        <Field
          label={t("trips.roster.nextStepLabel")}
          description={t("trips.roster.nextStepDescription")}
          hint={t("trips.details.optionalHint")}
        >
          <textarea
            name="note"
            rows={2}
            maxLength={280}
            defaultValue={nextStep}
            className={textareaClassFor(2)}
          />
        </Field>
        <SubmitButton
          pendingLabel={t("words.busy.saving")}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.roster.nextStepSave")}
        </SubmitButton>
      </FieldGrid>
    </details>
  );
}

function ReferralStudentControls({
  action,
  bookingId,
  referral,
  t,
}: {
  action: (formData: FormData) => void;
  bookingId: string;
  referral: ReferralControls | null;
  t: StaffTranslator;
}) {
  const linkButton = buttonClass({ variant: "link", size: "sm", flush: true });
  if (!referral) {
    return (
      <form action={action} className="mt-3">
        <input type="hidden" name="bookingId" value={bookingId} />
        <input type="hidden" name="act" value="mark" />
        <SubmitButton
          pendingLabel={t("words.busy.saving")}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.roster.referralMark")}
        </SubmitButton>
      </form>
    );
  }
  return (
    <div className="mt-3 text-sm" data-testid="referral-student">
      <p>{referral.markedLine}</p>
      <ul className="mt-1 space-y-1">
        {referral.papers.map(({ paper, label, doneLine }) => (
          <li key={paper}>
            <form action={action} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <input type="hidden" name="bookingId" value={bookingId} />
              <input type="hidden" name="paper" value={paper} />
              <input type="hidden" name="act" value={doneLine ? "uncollect" : "collect"} />
              <span className={doneLine ? "text-muted" : "font-medium text-warning-strong"}>
                {label}
              </span>
              {doneLine ? <span className="text-muted">{doneLine}</span> : null}
              <SubmitButton pendingLabel={t("words.busy.saving")} className={linkButton}>
                {doneLine ? t("trips.roster.referralUncollect") : t("trips.roster.referralCollect")}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
      <form action={action} className="mt-1">
        <input type="hidden" name="bookingId" value={bookingId} />
        <input type="hidden" name="act" value="unmark" />
        <SubmitButton pendingLabel={t("words.busy.saving")} className={linkButton}>
          {t("trips.roster.referralUnmark")}
        </SubmitButton>
      </form>
    </div>
  );
}
