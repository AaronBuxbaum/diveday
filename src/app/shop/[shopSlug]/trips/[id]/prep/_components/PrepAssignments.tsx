import { sectionCardClass } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { proposalKey } from "@/features/gear/gear-proposals";
import { rentalFitLineText } from "@/i18n/rental-labels";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { scopedId } from "@/lib/trips/element-id";
import {
  AssignedUnitTerm,
  AssignedUnitWords,
  AssignmentRow,
  counterHeldLine,
} from "./AssignmentRow";
import { AssignmentsHeading } from "./AssignmentsHeading";
import { kitGridClass, kitLineSettledClass } from "./prep-lines";
import type { PrepView } from "./prep-view";

const ASSIGNMENT_WORDS = [
  "gear.prep.proposal",
  "gear.prep.notice",
  "gear.prep.pickUnit",
  "gear.prep.assigning",
  "gear.prep.assignAnyway",
  "gear.prep.returnAllGood",
  "gear.prep.returnFitAdjusted",
  "gear.prep.returnServiceConcern",
  "gear.prep.returnCancelConcern",
  "gear.prep.returnNoteLabel",
  "gear.prep.returnNotePlaceholder",
  "gear.prep.returnPullToBench",
  "gear.prep.backUnit",
  "gear.prep.backProblem",
  "gear.prep.backNoteLabel",
  "gear.prep.backNotePlaceholder",
] as const;

/** Which tagged unit each renting diver takes, and the set going out and coming home. */
export function PrepAssignments({ view }: { view: PrepView }) {
  const { prep, locale, timeZone, idPrefix, cancelled, sailed } = view;
  const { assignmentRows, proposals } = prep;
  /** Proposed units in roster order; they become reservations only on confirmation, which is unavailable after cancellation or sailing. */
  const proposalPicks =
    cancelled || sailed
      ? []
      : assignmentRows.flatMap(({ diver, wanted }) =>
          wanted.flatMap((item) => {
            const unit = proposals.get(proposalKey(diver.bookingId, item.kind));
            return unit ? [{ bookingId: diver.bookingId, gearItemId: unit.id }] : [];
          }),
        );
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={ASSIGNMENT_WORDS}>
      <section aria-labelledby={scopedId(idPrefix, "assignments-heading")}>
        <AssignmentsHeading view={view} proposalPicks={proposalPicks} />
        <ul
          className={sectionCardClass({
            padding: "none",
            className: "mt-4 divide-y divide-border overflow-hidden",
          })}
        >
          {assignmentRows.map((row) => (
            <AssignmentRow key={row.diver.bookingId} view={view} row={row} />
          ))}
        </ul>
      </section>
    </StaffIntlProvider>
  );
}

/** Paper projection of assigned units and their warnings/hand-over state; interactive controls are omitted. */
export function PrepAssignedPaper({ view }: { view: PrepView }) {
  const { prep, t, locale, idPrefix } = view;
  const rows = prep.assignmentRows.filter((row) => row.assigned.length > 0);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={scopedId(idPrefix, "assignments-heading")}>
      <h2
        id={scopedId(idPrefix, "assignments-heading")}
        tabIndex={-1}
        className={`scroll-mt-28 ${SECTION_TITLE_CLASS}`}
      >
        {t("gear.prep.heading")}
      </h2>
      <ul
        className={sectionCardClass({ padding: "none", className: "mt-4 divide-y divide-border" })}
      >
        {rows.map(({ diver, assigned, needsStaffFit, counterHeld }) => (
          <li key={diver.bookingId} className="px-4 py-3 sm:px-5">
            <p className="font-medium">{diver.fullName}</p>
            {needsStaffFit ? (
              <p className="mt-1 text-sm font-medium text-warning-strong">
                {rentalFitLineText(t, locale, {
                  state: "needs_staff_fit",
                  note: needsStaffFit.note,
                })}
              </p>
            ) : null}
            {counterHeld.length > 0 ? (
              <p className="mt-1 text-sm text-warning-strong">
                {counterHeldLine(t, locale, counterHeld)}
              </p>
            ) : null}
            <dl className={kitGridClass}>
              {assigned.map((assignment) => (
                <div key={assignment.reservationId} className={kitLineSettledClass}>
                  <AssignedUnitTerm t={t} assignment={assignment} />
                  <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <AssignedUnitWords
                      t={t}
                      assignment={assignment}
                      wetsuitThicknessMm={prep.trip.wetsuitThicknessMm}
                    />
                    {assignment.checkedOutAt ? (
                      <span className="text-muted">{t("gear.prep.outLabel")}</span>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}
