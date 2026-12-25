import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import {
  ChoiceFieldset,
  ChoiceRow,
  controlClass,
  DateField,
  Field,
  FormStatus,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { FormNotice } from "@/lib/platform/staff-notices";
import {
  INCIDENT_HANDOVER_KINDS,
  INCIDENT_KINDS,
  INCIDENT_OXYGEN_MINUTES_MAX,
  INCIDENT_SEVERITIES,
  INCIDENT_SHORT_TEXT_MAX,
  INCIDENT_TEXT_MAX,
  type IncidentDraftFields,
} from "@/lib/safety/incident-reports";
import { toDateInputValue, toTimeInputValue, utcToWallTime } from "@/lib/time/zoned";
import { HANDOVER_KIND_KEYS } from "./incident-words";

/** A yes/no pair that starts unanswered: a blank is never read as "no". */
function YesNo({
  name,
  legend,
  value,
  t,
}: {
  name: string;
  legend: string;
  value: boolean | null;
  t: StaffTranslator;
}) {
  return (
    <ChoiceFieldset legend={legend} bodyClassName="flex flex-wrap gap-x-6">
      <ChoiceRow type="radio" name={name} value="yes" defaultChecked={value === true}>
        {t("incidents.form.yes")}
      </ChoiceRow>
      <ChoiceRow type="radio" name={name} value="no" defaultChecked={value === false}>
        {t("incidents.form.no")}
      </ChoiceRow>
    </ChoiceFieldset>
  );
}

type DraftSection = { fields: IncidentDraftFields; t: StaffTranslator };

function WhenAndWhere({
  fields,
  diveSites,
  timeZone,
  zoneName,
  t,
}: DraftSection & {
  diveSites: readonly { id: string; name: string }[];
  timeZone: string;
  zoneName: string;
}) {
  const occurred = fields.occurredAt ? utcToWallTime(fields.occurredAt, timeZone) : null;
  return (
    <SectionCard
      title={t("incidents.form.whenWhere")}
      description={t("incidents.page.timesIn", { zone: zoneName })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("incidents.form.occurredOn")} hint={t("incidents.form.optional")}>
          <DateField name="occurredOn" defaultValue={occurred ? toDateInputValue(occurred) : ""} />
        </Field>
        <Field label={t("incidents.form.occurredTime")} hint={t("incidents.form.optional")}>
          <DateField
            name="occurredTime"
            type="time"
            defaultValue={occurred ? toTimeInputValue(occurred) : ""}
          />
        </Field>
        <Field label={t("incidents.form.diveSite")}>
          <Select name="diveSiteId" defaultValue={fields.diveSiteId ?? ""} className={controlClass}>
            <option value="">{t("incidents.form.diveSiteNone")}</option>
            {diveSites.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t("incidents.form.locationText")}
          hint={t("incidents.form.optional")}
          description={t("incidents.form.locationHint")}
        >
          <input
            name="locationText"
            defaultValue={fields.locationText ?? ""}
            maxLength={INCIDENT_SHORT_TEXT_MAX}
            className={controlClass}
          />
        </Field>
      </div>
      <Field
        className="mt-4"
        label={t("incidents.form.whatHappened")}
        hint={t("incidents.form.optional")}
        description={t("incidents.form.whatHappenedHint")}
      >
        <textarea
          rows={6}
          name="whatHappened"
          defaultValue={fields.whatHappened ?? ""}
          maxLength={INCIDENT_TEXT_MAX}
          className={textareaClassFor(6)}
        />
      </Field>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label={t("incidents.form.kind")}>
          <Select name="kind" defaultValue={fields.kind ?? ""} className={controlClass}>
            <option value="" />
            {INCIDENT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`incidents.kind.${kind}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("incidents.form.severity")}>
          <Select name="severity" defaultValue={fields.severity ?? ""} className={controlClass}>
            <option value="" />
            {INCIDENT_SEVERITIES.map((severity) => (
              <option key={severity} value={severity}>
                {t(`incidents.severity.${severity}`)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </SectionCard>
  );
}

function CareGiven({ fields, t }: DraftSection) {
  return (
    <SectionCard title={t("incidents.form.care")}>
      <div className="space-y-4">
        <YesNo
          name="firstAidGiven"
          legend={t("incidents.form.firstAid")}
          value={fields.firstAidGiven}
          t={t}
        />
        <YesNo
          name="oxygenGiven"
          legend={t("incidents.form.oxygen")}
          value={fields.oxygenGiven}
          t={t}
        />
        <Field
          className="sm:max-w-60"
          label={t("incidents.form.oxygenMinutes")}
          hint={t("incidents.form.optional")}
          description={t("incidents.form.oxygenMinutesHint")}
        >
          <input
            name="oxygenMinutes"
            inputMode="numeric"
            pattern="[0-9]*"
            max={INCIDENT_OXYGEN_MINUTES_MAX}
            defaultValue={fields.oxygenMinutes ?? ""}
            className={`${controlClass} tabular-nums`}
          />
        </Field>
        <YesNo
          name="emergencyServicesCalled"
          legend={t("incidents.form.emergencyServices")}
          value={fields.emergencyServicesCalled}
          t={t}
        />
      </div>
    </SectionCard>
  );
}

function Handover({
  fields,
  timeZone,
  t,
  children,
}: DraftSection & { timeZone: string; children: ReactNode }) {
  const handedOver = fields.handedOverAt ? utcToWallTime(fields.handedOverAt, timeZone) : null;
  return (
    <SectionCard title={t("incidents.form.handover")}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("incidents.form.handoverKind")}>
          <Select
            name="handoverKind"
            defaultValue={fields.handoverKind ?? ""}
            className={controlClass}
          >
            <option value="" />
            {INCIDENT_HANDOVER_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(HANDOVER_KIND_KEYS[kind])}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t("incidents.form.handoverDetail")}
          hint={t("incidents.form.optional")}
          description={t("incidents.form.handoverDetailHint")}
        >
          <input
            name="handoverDetail"
            defaultValue={fields.handoverDetail ?? ""}
            maxLength={INCIDENT_SHORT_TEXT_MAX}
            className={controlClass}
          />
        </Field>
        <Field label={t("incidents.form.handedOverOn")} hint={t("incidents.form.optional")}>
          <DateField
            name="handedOverOn"
            defaultValue={handedOver ? toDateInputValue(handedOver) : ""}
          />
        </Field>
        <Field label={t("incidents.form.handedOverTime")} hint={t("incidents.form.optional")}>
          <DateField
            name="handedOverTime"
            type="time"
            defaultValue={handedOver ? toTimeInputValue(handedOver) : ""}
          />
        </Field>
      </div>
      <Field
        className="mt-4"
        label={t("incidents.form.followUp")}
        hint={t("incidents.form.optional")}
        description={t("incidents.form.followUpHint")}
      >
        <textarea
          rows={3}
          name="followUp"
          defaultValue={fields.followUp ?? ""}
          maxLength={INCIDENT_TEXT_MAX}
          className={textareaClassFor(3)}
        />
      </Field>
      {children}
    </SectionCard>
  );
}

/** The draft's fields. */
export function IncidentDraftForm({
  fields,
  diveSites,
  timeZone,
  zoneName,
  action,
  notice,
  t,
}: {
  fields: IncidentDraftFields;
  diveSites: readonly { id: string; name: string }[];
  timeZone: string;
  zoneName: string;
  action: (formData: FormData) => Promise<void>;
  notice: FormNotice | undefined;
  t: StaffTranslator;
}) {
  return (
    <form action={action} className="space-y-10">
      <WhenAndWhere {...{ fields, diveSites, timeZone, zoneName, t }} />

      <CareGiven fields={fields} t={t} />

      <Handover fields={fields} timeZone={timeZone} t={t}>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
            {t("incidents.form.save")}
          </SubmitButton>
          <FormStatus tone={notice?.tone}>{notice?.text}</FormStatus>
        </div>
      </Handover>
    </form>
  );
}
