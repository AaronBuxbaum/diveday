import { Fragment, type ReactNode } from "react";
import { byPlace } from "@/components/ui/by-place";
import { ChoicePill } from "@/components/ui/form";
import {
  DIVER_MERGE_FIELDS,
  type DiverMergeField,
  type DiverMergePreview,
  type DiverMergeSide,
} from "@/db/people/diver-merge-preview";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { isMinorOnDate } from "@/lib/people/age";
import { displayStoredPhoneWhole } from "@/lib/people/forgiving-fields";
import {
  calendarDateInTimezone,
  formatCalendarDate,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

const FIELD_KEYS: Record<DiverMergeField, StaffMessageKey> = {
  fullName: "divers.mergePreview.fields.fullName",
  dateOfBirth: "divers.mergePreview.fields.dateOfBirth",
  email: "divers.mergePreview.fields.email",
  phone: "divers.mergePreview.fields.phone",
  emergencyContact: "divers.mergePreview.fields.emergencyContact",
  rentalFit: "divers.mergePreview.fields.rentalFit",
};

function fieldValue(
  field: DiverMergeField,
  side: DiverMergeSide,
  t: StaffTranslator,
  locale: string,
): string | null {
  switch (field) {
    case "fullName":
      return side.fullName;
    case "dateOfBirth":
      return side.dateOfBirth && isValidCalendarDate(side.dateOfBirth)
        ? formatCalendarDate(side.dateOfBirth, locale)
        : null;
    case "email":
      return side.email;
    case "phone":
      return side.phone ? displayStoredPhoneWhole(side.phone) : null;
    case "emergencyContact": {
      const parts = [
        side.emergencyContactName,
        side.emergencyContactPhone ? displayStoredPhoneWhole(side.emergencyContactPhone) : null,
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(" · ") : null;
    }
    case "rentalFit": {
      const fit = side.rentalFit;
      if (!fit) return null;
      const sizes = [
        fit.bcdSize ? t("divers.mergePreview.sizes.bcd", { size: fit.bcdSize }) : null,
        fit.wetsuitSize ? t("divers.mergePreview.sizes.wetsuit", { size: fit.wetsuitSize }) : null,
        fit.drysuitSize ? t("divers.mergePreview.sizes.drysuit", { size: fit.drysuitSize }) : null,
        fit.bootSize ? t("divers.mergePreview.sizes.boots", { size: fit.bootSize }) : null,
        fit.finSize ? t("divers.mergePreview.sizes.fins", { size: fit.finSize }) : null,
        fit.weightPreference
          ? t("divers.mergePreview.sizes.weights", { size: fit.weightPreference })
          : null,
      ].filter(Boolean);
      return sizes.length > 0 ? sizes.join(" · ") : null;
    }
  }
}

/** **An address breaks where it reads, never inside a word**. */
export function EmailCell({ value }: { value: string }) {
  const at = value.indexOf("@");
  const local = at < 0 ? value : value.slice(0, at + 1);
  const domain = at < 0 ? "" : value.slice(at + 1);
  const parts = domain.split(/(?=\.)/);
  return (
    <span className="break-words">
      {local}
      {domain ? <wbr /> : null}
      {byPlace(parts, (part, index) => (
        <>
          {index > 0 ? <wbr /> : null}
          {part}
        </>
      ))}
    </span>
  );
}

/** How a value reads in its cell. */
function fieldDisplay(field: DiverMergeField, side: DiverMergeSide, value: string): ReactNode {
  if (field === "phone") return <span className="whitespace-nowrap">{value}</span>;
  if (field === "email") return <EmailCell value={value} />;
  if (field === "emergencyContact" && side.emergencyContactPhone) {
    const phone = displayStoredPhoneWhole(side.emergencyContactPhone);
    return (
      <>
        {side.emergencyContactName ? `${side.emergencyContactName} · ` : null}
        <span className="whitespace-nowrap">{phone}</span>
      </>
    );
  }
  return value;
}

/**
 * An email is one unbroken word, so its row takes the card's width: its label on its own line under
 * the name, then the two values, half the card each, never a third (layer 7).
 */
function FullWidthRows({
  label,
  source,
  survivor,
}: {
  label: string;
  source: ReactNode;
  survivor: ReactNode;
}) {
  return (
    <>
      <tr className="block border-t border-border sm:table-row">
        <th
          scope="rowgroup"
          colSpan={3}
          className="block pt-3 pb-1 text-start font-normal text-muted sm:table-cell"
        >
          {label}
        </th>
      </tr>
      <tr className="block sm:table-row">
        <td colSpan={3} className="block pb-3 sm:table-cell">
          <div className="grid grid-cols-2 gap-x-3">
            <div className="min-w-0">{source}</div>
            <div className="min-w-0">{survivor}</div>
          </div>
        </td>
      </tr>
    </>
  );
}

/** One field of one record: a choice when the two disagree on it, its value otherwise. */
function FieldCell({
  field,
  side,
  choice,
  disputed,
  locale,
  t,
}: {
  field: DiverMergeField;
  side: DiverMergeSide;
  choice: "source" | "survivor";
  disputed: boolean;
  locale: string;
  t: StaffTranslator;
}) {
  const value = fieldValue(field, side, t, locale);
  if (!value) {
    return <span className="text-muted">{t("divers.mergePreview.notOnFile")}</span>;
  }
  if (!disputed) return fieldDisplay(field, side, value);
  return (
    <ChoicePill
      type="radio"
      name={`keep_${field}`}
      value={choice}
      defaultChecked={choice === "survivor"}
      aria-label={t("divers.mergePreview.keepValue", { value })}
    >
      {fieldDisplay(field, side, value)}
    </ChoicePill>
  );
}

function SideHeading({
  label,
  side,
  detail,
  t,
}: {
  label: string;
  side: DiverMergeSide;
  detail: string | undefined;
  t: StaffTranslator;
}) {
  return (
    <th scope="col" className="pb-2 text-start font-semibold">
      <span className="block text-xs font-normal text-muted">{label}</span>
      {side.fullName}
      {detail ? <span className="block text-xs font-normal text-muted">{detail}</span> : null}
      {/* A medical answer still open on a side is said on that side, in danger tone: it is the one
          thing a newer release on the other record could quietly stand over once the two are one. */}
      {side.medical.openMedicalHold || side.medical.declinedClearance ? (
        <span className="mt-1 block text-xs font-medium text-danger">
          {side.medical.declinedClearance
            ? t("divers.mergePreview.declinedClearance")
            : t("divers.mergePreview.openMedicalHold")}
        </span>
      ) : null}
    </th>
  );
}

/** The two records field by field, the one merged away beside the one kept. */
export function MergeFieldsTable({
  preview,
  sideDetail,
  locale,
  timeZone,
  t,
}: {
  preview: DiverMergePreview;
  /** What tells the two apart in their headings, when they share a name. */
  sideDetail: ((side: DiverMergeSide) => string) | undefined;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  const { source, survivor } = preview;
  const conflicts = new Set(preview.conflicts);
  // Which date stays decides who must have co-signed: a minor's release
  // without a guardian's signature blocks the seat (`guardianSignatureMissing`).
  const today = calendarDateInTimezone(nowDate(), timeZone);
  const isMinor = (side: DiverMergeSide) =>
    Boolean(
      side.dateOfBirth &&
        isValidCalendarDate(side.dateOfBirth) &&
        isMinorOnDate(side.dateOfBirth, today),
    );
  const minorDateInPlay =
    conflicts.has("dateOfBirth") && (isMinor(source) || isMinor(survivor)) && !preview.refusal;

  const cell = (field: DiverMergeField, choice: "source" | "survivor") => (
    <FieldCell
      {...{ field, choice, locale, t }}
      side={preview[choice]}
      disputed={conflicts.has(field)}
    />
  );
  return (
    <table className="block w-full border-collapse text-sm [overflow-wrap:anywhere] sm:table sm:table-fixed">
      <thead className="block sm:table-header-group">
        <tr className="grid grid-cols-2 gap-x-3 sm:table-row">
          <th
            scope="col"
            className="hidden pb-2 text-start font-normal text-muted sm:table-cell sm:w-1/4"
          >
            <span className="sr-only">{t("divers.mergePreview.detailsHeading")}</span>
          </th>
          <SideHeading
            label={t("divers.mergePreview.mergedAway")}
            side={source}
            detail={sideDetail?.(source)}
            t={t}
          />
          <SideHeading
            label={t("divers.mergePreview.kept")}
            side={survivor}
            detail={sideDetail?.(survivor)}
            t={t}
          />
        </tr>
      </thead>
      <tbody className="block sm:table-row-group">
        {DIVER_MERGE_FIELDS.map((field) => (
          <Fragment key={field}>
            {field === "email" ? (
              <FullWidthRows
                label={t(FIELD_KEYS[field])}
                source={cell(field, "source")}
                survivor={cell(field, "survivor")}
              />
            ) : (
              <tr className="grid grid-cols-2 gap-x-3 border-t border-border align-top sm:table-row">
                <th
                  scope="row"
                  className="col-span-2 pt-3 pb-1 text-start font-normal text-muted sm:py-3 sm:pe-3"
                >
                  {t(FIELD_KEYS[field])}
                </th>
                <td className="pb-3 sm:py-3 sm:pe-3">{cell(field, "source")}</td>
                <td className="pb-3 sm:py-3">{cell(field, "survivor")}</td>
              </tr>
            )}
            {field === "dateOfBirth" && minorDateInPlay ? (
              <tr className="block sm:table-row">
                <td className="hidden sm:table-cell" />
                <td colSpan={2} className="block pb-3 text-sm text-warning-strong sm:table-cell">
                  {t("divers.mergePreview.birthDateMinorHint")}
                </td>
              </tr>
            ) : null}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
