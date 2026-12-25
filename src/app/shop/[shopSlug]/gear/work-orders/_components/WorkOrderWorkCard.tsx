import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import {
  ChoiceFieldset,
  ChoiceRow,
  controlClass,
  DateField,
  Field,
  FieldActions,
  FieldGrid,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { WorkOrderDetail } from "@/features/gear/work-order-reads";
import { gearItemKindLabel } from "@/i18n/gear-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  workOrderCareLabel,
  workOrderOutcomeLabel,
  workOrderOutcomeTone,
} from "@/i18n/work-order-labels";
import type { GearItemKind, GearServiceClock } from "@/lib/gear/gear";
import {
  type CustomerRegulatorServiceMonths,
  suggestCareDueOn,
  WORK_ORDER_OUTCOMES,
  WORK_ORDER_TEXT_LIMITS,
  workOrderCareKinds,
} from "@/lib/gear/work-orders";
import { type CalendarDate, formatCalendarDate } from "@/lib/time/calendar-date";
import { recordWorkOrderWorkAction } from "../actions";

/** One piece the job was done on: a customer's, or the shop's own unit (no piece id). */
type WorkPiece = { id: string | null; kind: GearItemKind; label: string };

/**
 * **The Work done record**: how the job ended and, when it was done, each check the technician
 * performed, passed or failed, on the day they did it, with the next due date they confirm.
 */
export function WorkOrderWorkCard({
  detail,
  previousClocks,
  customerRegulatorMonths,
  todayLocal,
  locale,
  t,
}: {
  detail: WorkOrderDetail;
  /** A shop unit's last reading of each clock, carried into the suggestions. */
  previousClocks: readonly GearServiceClock[];
  /** The shop's interval for a customer's regulator (`shops.customer_regulator_service_months`). */
  customerRegulatorMonths: CustomerRegulatorServiceMonths;
  todayLocal: CalendarDate;
  locale: string;
  t: StaffTranslator;
}) {
  const { workOrder } = detail;
  const pieces: WorkPiece[] =
    detail.subject === "unit" && detail.gearItemKind
      ? [{ id: null, kind: detail.gearItemKind, label: detail.gearItemLabel ?? "" }]
      : detail.pieces.map((piece) => ({
          id: piece.id,
          kind: piece.kind,
          label: [gearItemKindLabel(t, piece.kind), piece.brandModel].filter(Boolean).join(" · "),
        }));

  if (workOrder.outcome)
    return <RecordedWork outcome={workOrder.outcome} {...{ detail, pieces, locale, t }} />;

  // Nothing to record on a deleted ticket, or one already collected: the
  // ticket's own record says what happened.
  if (workOrder.deletedAt !== null || workOrder.status === "picked_up") return null;

  const previous = new Map(previousClocks.map((clock) => [clock.kind, clock]));

  return (
    <SectionCard
      title={t("workOrders.work.heading")}
      description={t("workOrders.work.description")}
      padding="lg"
    >
      <FieldGrid as="form" action={recordWorkOrderWorkAction} columns={2}>
        <input type="hidden" name="workOrderId" value={workOrder.id} />
        <ChoiceFieldset
          legend={t("workOrders.work.outcome")}
          required
          className="col-span-full"
          bodyClassName="grid gap-1 sm:grid-cols-2"
        >
          {WORK_ORDER_OUTCOMES.map((value) => (
            <ChoiceRow
              key={value}
              type="radio"
              name="outcome"
              value={value}
              required
              defaultChecked={value === "done"}
            >
              {workOrderOutcomeLabel(t, value)}
            </ChoiceRow>
          ))}
        </ChoiceFieldset>
        <Field
          label={t("workOrders.work.outcomeNote")}
          hint={t("workOrders.work.outcomeNoteHint")}
          htmlFor="outcome-note"
          className="col-span-full"
        >
          <textarea
            id="outcome-note"
            name="outcomeNote"
            rows={2}
            maxLength={WORK_ORDER_TEXT_LIMITS.outcomeNote}
            className={textareaClassFor(2)}
          />
        </Field>
        <Field label={t("workOrders.work.performedOn")} htmlFor="performed-on" required>
          <DateField
            id="performed-on"
            name="performedOn"
            required
            max={todayLocal}
            defaultValue={todayLocal}
          />
        </Field>

        {pieces.map((piece, at) => (
          <PieceCare
            key={piece.id ?? "unit"}
            piece={piece}
            firstRow={pieces
              .slice(0, at)
              .reduce((rows, earlier) => rows + workOrderCareKinds(earlier.kind).length, 0)}
            subject={detail.subject}
            previous={previous}
            customerRegulatorMonths={customerRegulatorMonths}
            todayLocal={todayLocal}
            t={t}
          />
        ))}

        <FieldActions>
          <SubmitButton
            pendingLabel={t("words.busy.recording")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("workOrders.work.record")}
          </SubmitButton>
        </FieldActions>
      </FieldGrid>
    </SectionCard>
  );
}

function PieceCare({
  piece,
  firstRow,
  subject,
  previous,
  customerRegulatorMonths,
  todayLocal,
  t,
}: {
  piece: WorkPiece;
  firstRow: number;
  subject: WorkOrderDetail["subject"];
  previous: ReadonlyMap<string, GearServiceClock>;
  customerRegulatorMonths: CustomerRegulatorServiceMonths;
  todayLocal: CalendarDate;
  t: StaffTranslator;
}) {
  return (
    <fieldset className="col-span-full">
      <legend className="font-medium">{piece.label}</legend>
      <div className="mt-2 flex flex-col gap-4">
        {workOrderCareKinds(piece.kind).map((careKind, at) => {
          const n = firstRow + at;
          const clock = previous.get(careKind) ?? null;
          const suggested = suggestCareDueOn({
            subject,
            itemKind: piece.kind,
            careKind,
            performedOn: todayLocal,
            previous: clock,
            customerRegulatorMonths,
          });
          const careLabel = workOrderCareLabel(t, careKind);
          const runsClock = careKind !== "note";
          return (
            <FieldGrid key={careKind} columns={3}>
              <input type="hidden" name={`care.${n}.kind`} value={careKind} />
              <input type="hidden" name={`care.${n}.customerGearItemId`} value={piece.id ?? ""} />
              <Field label={careLabel} htmlFor={`care-${n}-result`}>
                <Select id={`care-${n}-result`} name={`care.${n}.result`} className={controlClass}>
                  <option value="">{t("workOrders.work.notDone")}</option>
                  <option value="passed">{t("workOrders.work.passed")}</option>
                  <option value="failed">{t("workOrders.work.failed")}</option>
                </Select>
              </Field>
              {runsClock ? (
                <Field
                  label={t("workOrders.work.nextDueOn")}
                  hint={t("workOrders.form.optionalHint")}
                  htmlFor={`care-${n}-due`}
                >
                  <DateField
                    id={`care-${n}-due`}
                    name={`care.${n}.nextDueOn`}
                    defaultValue={suggested ?? ""}
                  />
                </Field>
              ) : null}
              {runsClock && subject === "unit" ? (
                <Field
                  label={t("workOrders.work.nextDueDives")}
                  hint={t("workOrders.form.optionalHint")}
                  htmlFor={`care-${n}-dives`}
                >
                  <input
                    id={`care-${n}-dives`}
                    type="number"
                    name={`care.${n}.nextDueDives`}
                    min={1}
                    max={9999}
                    inputMode="numeric"
                    defaultValue={clock?.nextDueDives ?? ""}
                    className={controlClass}
                  />
                </Field>
              ) : null}
            </FieldGrid>
          );
        })}
      </div>
    </fieldset>
  );
}

function RecordedWork({
  outcome,
  detail,
  pieces,
  locale,
  t,
}: {
  outcome: NonNullable<WorkOrderDetail["workOrder"]["outcome"]>;
  detail: WorkOrderDetail;
  pieces: WorkPiece[];
  locale: string;
  t: StaffTranslator;
}) {
  const pieceLabel = new Map(pieces.map((piece) => [piece.id ?? "unit", piece.label]));
  return (
    <SectionCard title={t("workOrders.work.heading")} padding="lg">
      <Badge tone={workOrderOutcomeTone(outcome)}>{workOrderOutcomeLabel(t, outcome)}</Badge>
      {detail.workOrder.outcomeNote ? (
        <p className="mt-3 whitespace-pre-line">{detail.workOrder.outcomeNote}</p>
      ) : null}
      {detail.care.length > 0 ? (
        <ul className="mt-4 flex flex-col gap-2 text-sm">
          {detail.care.map((row) => (
            <li key={row.id}>
              <span className="font-medium">
                {pieces.length > 1
                  ? `${pieceLabel.get(row.customerGearItemId ?? "unit") ?? ""} · `
                  : null}
                {workOrderCareLabel(t, row.kind)}
              </span>{" "}
              <span className="text-muted">
                {[
                  t(row.passed ? "workOrders.work.passed" : "workOrders.work.failed"),
                  formatCalendarDate(row.performedOn, locale),
                  row.nextDueOn
                    ? t("workOrders.work.nextDue", {
                        date: formatCalendarDate(row.nextDueOn, locale),
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </SectionCard>
  );
}
