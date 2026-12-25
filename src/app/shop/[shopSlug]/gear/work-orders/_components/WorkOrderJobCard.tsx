import { AssistFillButton } from "@/components/assists/AssistFillButton";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import {
  controlClass,
  DateField,
  Field,
  FieldActions,
  FieldGrid,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { WorkOrder } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { WORK_ORDER_TEXT_LIMITS } from "@/lib/gear/work-orders";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { saveWorkOrderAction } from "../actions";

export type JobCardWorkOrder = Pick<
  WorkOrder,
  | "id"
  | "status"
  | "reportedProblem"
  | "promisedOn"
  | "technicianPersonId"
  | "technicianNotes"
  | "workPerformed"
>;

/**
 * **The job**: problem, promise date, technician, bench notes, and customer line save atomically in
 * one form.
 */
export function WorkOrderJobCard({
  workOrder,
  unit,
  staff,
  technicianName,
  readOnly,
  formOpen = false,
  locale,
  t,
  draftNote,
}: {
  workOrder: JobCardWorkOrder;
  /** The shop's own unit: nobody "reports" a problem with it, staff found one. */
  unit: boolean;
  staff: JobStaff;
  technicianName: string | null;
  readOnly: boolean;
  formOpen?: boolean;
  locale: string;
  t: StaffTranslator;
  /** Claude's draft of the customer line from the bench notes (`bench`); absent while dark. */
  draftNote?: DraftNote;
}) {
  const facts = <JobFacts {...{ workOrder, technicianName, locale, t }} />;
  if (readOnly)
    return (
      <SectionCard title={t("workOrders.detail.jobHeading")} padding="lg">
        {facts}
      </SectionCard>
    );

  const form = <JobForm {...{ workOrder, unit, staff, technicianName, t, draftNote }} />;
  return (
    <SectionCard title={t("workOrders.detail.jobHeading")} padding="lg">
      {workOrder.status === "picked_up" ? <div>{facts}</div> : null}
      <div>
        {workOrder.status === "picked_up" ? (
          <details className="group mt-4" open={formOpen || undefined}>
            <summary
              className={buttonClass({
                variant: "link",
                flush: true,
                className: "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden",
              })}
            >
              {t("workOrders.detail.editJob")}
              <DisclosureCaret direction="down" className="group-open:rotate-180" />
            </summary>
            <div className="mt-3">{form}</div>
          </details>
        ) : (
          form
        )}
      </div>
    </SectionCard>
  );
}

type JobStaff = { person: { id: string; fullName: string } }[];
type DraftNote = (form: Record<string, string>) => Promise<Record<string, string> | null>;

function JobFacts({
  workOrder,
  technicianName,
  locale,
  t,
}: {
  workOrder: JobCardWorkOrder;
  technicianName: string | null;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <>
      <p className="whitespace-pre-line">{workOrder.reportedProblem}</p>
      <p className="mt-2 text-muted text-sm">
        {[
          workOrder.promisedOn
            ? t("workOrders.board.promised", {
                date: formatCalendarDate(workOrder.promisedOn, locale),
              })
            : null,
          technicianName ? t("workOrders.board.with", { name: technicianName }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {workOrder.technicianNotes ? (
        <div className="mt-3">
          <p className="text-sm text-muted">
            {t("workOrders.detail.technicianNotes")} · {t("workOrders.detail.technicianNotesHint")}
          </p>
          <p className="whitespace-pre-line">{workOrder.technicianNotes}</p>
        </div>
      ) : null}
      {workOrder.workPerformed ? (
        <div className="mt-3">
          <p className="text-sm text-muted">
            {t("workOrders.detail.workPerformed")} · {t("workOrders.detail.workPerformedHint")}
          </p>
          <p className="whitespace-pre-line">{workOrder.workPerformed}</p>
        </div>
      ) : null}
    </>
  );
}

function JobForm({
  workOrder,
  unit,
  staff,
  technicianName,
  t,
  draftNote,
}: {
  workOrder: JobCardWorkOrder;
  unit: boolean;
  staff: JobStaff;
  technicianName: string | null;
  t: StaffTranslator;
  draftNote: DraftNote | undefined;
}) {
  // A technician no longer on the staff list stays selectable on the ticket
  // they already hold, so saving the notes never silently unassigns them.
  const assignedMissing =
    workOrder.technicianPersonId !== null &&
    !staff.some((member) => member.person.id === workOrder.technicianPersonId);

  return (
    <FieldGrid as="form" action={saveWorkOrderAction} columns={2}>
      <input type="hidden" name="workOrderId" value={workOrder.id} />
      <Field
        label={t(unit ? "workOrders.form.reportedProblemUnit" : "workOrders.form.reportedProblem")}
        htmlFor="reported-problem"
        required
        className="col-span-full"
      >
        <textarea
          id="reported-problem"
          name="reportedProblem"
          rows={3}
          required
          defaultValue={workOrder.reportedProblem}
          maxLength={WORK_ORDER_TEXT_LIMITS.reportedProblem}
          className={textareaClassFor(3)}
        />
      </Field>
      <Field
        label={t("workOrders.form.promisedOn")}
        hint={t("workOrders.form.optionalHint")}
        htmlFor="promised-on"
      >
        <DateField id="promised-on" name="promisedOn" defaultValue={workOrder.promisedOn ?? ""} />
      </Field>
      <Field label={t("workOrders.form.technician")} htmlFor="work-order-technician">
        <Select
          id="work-order-technician"
          name="technicianPersonId"
          defaultValue={workOrder.technicianPersonId ?? ""}
          className={controlClass}
        >
          <option value="">{t("workOrders.form.technicianNone")}</option>
          {assignedMissing && workOrder.technicianPersonId && technicianName ? (
            <option value={workOrder.technicianPersonId}>{technicianName}</option>
          ) : null}
          {staff.map((member) => (
            <option key={member.person.id} value={member.person.id}>
              {member.person.fullName}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label={t("workOrders.detail.technicianNotes")}
        hint={t("workOrders.detail.technicianNotesHint")}
        htmlFor="technician-notes"
        className="col-span-full"
      >
        <textarea
          id="technician-notes"
          name="technicianNotes"
          rows={3}
          defaultValue={workOrder.technicianNotes ?? ""}
          maxLength={WORK_ORDER_TEXT_LIMITS.technicianNotes}
          className={textareaClassFor(3)}
        />
      </Field>
      <Field
        label={t("workOrders.detail.workPerformed")}
        hint={t("workOrders.detail.workPerformedHint")}
        htmlFor="work-performed"
        className="col-span-full"
      >
        <textarea
          id="work-performed"
          name="workPerformed"
          rows={3}
          defaultValue={workOrder.workPerformed ?? ""}
          maxLength={WORK_ORDER_TEXT_LIMITS.workPerformed}
          className={textareaClassFor(3)}
        />
        {draftNote && !unit ? (
          <div className="mt-2">
            <AssistFillButton
              draft={draftNote}
              label={t("deskAssists.bench.draft")}
              pendingLabel={t("deskAssists.drafting")}
              emptyLabel={t("deskAssists.nothing")}
            />
          </div>
        ) : null}
      </Field>
      <FieldActions>
        <SubmitButton
          pendingLabel={t("words.busy.saving")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("workOrders.form.save")}
        </SubmitButton>
      </FieldActions>
    </FieldGrid>
  );
}
