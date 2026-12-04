import { controlClass, DateField, Field } from "@/components/ui/form";
import type { Boat } from "@/features/crew-and-boats/boats";
import { boatSafetyNoticeText } from "@/i18n/boat-safety-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  boatCapacityAboveTotalPersons,
  boatPaperNotices,
  boatSafetyNoticeTone,
} from "@/lib/safety/boat-safety";
import { MAX_CALL_SIGN_LENGTH, MAX_WORKING_CHANNEL_LENGTH } from "@/lib/safety/emergency-reference";
import { formatCalendarDateRange } from "@/lib/time/format";
import { SERVICE_WINDOW_REASON_MAX } from "@/lib/trips/service-window";

/**
 * **The certificate and the paper dates** (roadmap N-10), under the boat's
 * own line: the passenger limit, the total-persons limit with the crew and the
 * certificate's own expiry (#2302), then the three dates the boat renews.
 * Captioned, because a date box with only a placeholder says nothing once it
 * holds a date. All optional: an empty box is a boat the shop has not dated,
 * and nothing reads it as expired.
 *
 * The boat's radio identity sits with its papers (fourth review, item 11):
 * call sign and MMSI, the facts the departure's emergency card prints in
 * place of the shop-wide vessel line.
 */
export function BoatPaperFields({
  boat,
  t,
  className = "",
  invalid = false,
  radioInvalid = false,
  channelInvalid = false,
  error,
}: {
  boat?: Boat;
  t: StaffTranslator;
  className?: string;
  /** The row's certificate error (H-20261009-certificate-caps-seats): the limit box is half of it. */
  invalid?: boolean;
  /** The radio identity failed validation, rather than a certificate limit. */
  radioInvalid?: boolean;
  /** A working channel reserved for distress/calling was refused. */
  channelInvalid?: boolean;
  error?: string;
}) {
  return (
    <div
      className={`grid w-full grid-cols-1 gap-3 sm:basis-full sm:grid-cols-2 ${className}`.trim()}
    >
      <Field
        hint={t("boats.optionalHint")}
        error={invalid ? error : undefined}
        label={t("boats.certifiedPassengersLabel")}
      >
        <input
          name="certifiedPassengers"
          aria-invalid={invalid || undefined}
          type="number"
          min={1}
          max={999}
          inputMode="numeric"
          defaultValue={boat?.certifiedPassengers ?? ""}
          className={`${controlClass} tabular-nums`}
        />
      </Field>
      <Field
        hint={t("boats.optionalHint")}
        error={invalid ? error : undefined}
        label={t("boats.certifiedTotalPersonsLabel")}
      >
        <input
          name="certifiedTotalPersons"
          aria-invalid={invalid || undefined}
          type="number"
          min={1}
          max={999}
          inputMode="numeric"
          defaultValue={boat?.certifiedTotalPersons ?? ""}
          className={`${controlClass} tabular-nums`}
        />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.coiExpiresLabel")}>
        <DateField name="coiExpiresOn" defaultValue={boat?.coiExpiresOn ?? ""} />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.inspectionDueLabel")}>
        <DateField name="inspectionDueOn" defaultValue={boat?.inspectionDueOn ?? ""} />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.registrationExpiresLabel")}>
        <DateField name="registrationExpiresOn" defaultValue={boat?.registrationExpiresOn ?? ""} />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.insuranceExpiresLabel")}>
        <DateField name="insuranceExpiresOn" defaultValue={boat?.insuranceExpiresOn ?? ""} />
      </Field>
      <Field
        hint={t("boats.optionalHint")}
        error={radioInvalid ? error : undefined}
        label={t("boats.callSignLabel")}
      >
        <input
          name="callSign"
          aria-invalid={radioInvalid || undefined}
          type="text"
          maxLength={MAX_CALL_SIGN_LENGTH}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          defaultValue={boat?.callSign ?? ""}
          className={`${controlClass} font-mono uppercase`}
        />
      </Field>
      <Field
        hint={t("boats.optionalHint")}
        error={radioInvalid ? error : undefined}
        label={t("boats.mmsiLabel")}
        description={t("boats.mmsiHint")}
      >
        <input
          name="mmsi"
          aria-invalid={radioInvalid || undefined}
          type="text"
          inputMode="numeric"
          maxLength={11}
          autoComplete="off"
          defaultValue={boat?.mmsi ?? ""}
          className={`${controlClass} font-mono tabular-nums`}
        />
      </Field>
      <Field
        hint={t("boats.optionalHint")}
        error={radioInvalid || channelInvalid ? error : undefined}
        label={t("boats.workingChannelLabel")}
        description={t("boats.workingChannelHint")}
      >
        <input
          name="workingChannel"
          aria-invalid={radioInvalid || channelInvalid || undefined}
          type="text"
          maxLength={MAX_WORKING_CHANNEL_LENGTH}
          autoComplete="off"
          spellCheck={false}
          defaultValue={boat?.workingChannel ?? ""}
          className={`${controlClass} font-mono tabular-nums`}
        />
      </Field>
      {/* The hull in the yard (loop 5, row 5): both days or neither. The
          builder refuses the boat for a day inside them and the board warns
          about a departure already on it. */}
      <Field hint={t("boats.optionalHint")} label={t("boats.outOfServiceFromLabel")}>
        <DateField name="outOfServiceFrom" defaultValue={boat?.outOfServiceFrom ?? ""} />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.outOfServiceUntilLabel")}>
        <DateField name="outOfServiceUntil" defaultValue={boat?.outOfServiceUntil ?? ""} />
      </Field>
      <Field hint={t("boats.optionalHint")} label={t("boats.outOfServiceReasonLabel")}>
        <input
          name="outOfServiceReason"
          type="text"
          maxLength={SERVICE_WINDOW_REASON_MAX}
          defaultValue={boat?.outOfServiceReason ?? ""}
          className={controlClass}
        />
      </Field>
    </div>
  );
}

/**
 * What the row's own numbers say: total occupants over the total-person limit,
 * and a paper inside its last 30 days or past them.
 * Nothing renders for a boat in order.
 *
 * A total-person mismatch prevents a contradictory boat setup; the passenger
 * certificate remains a separate limit on upcoming trip bookings. The papers
 * still only inform, and a lapsed one reads in danger ink, as on the manifest
 * and Today (H-20261015-lapsed-boat-papers-loud).
 */
const PAPER_INK = {
  danger: "font-medium text-danger",
  warning: "font-medium text-warning-strong",
  neutral: "text-muted",
} as const;

export function BoatPaperFacts({
  boat,
  t,
  todayLocal,
  locale,
}: {
  boat: Boat;
  t: StaffTranslator;
  todayLocal: string;
  locale: string;
}) {
  const papers = boatPaperNotices(boat, todayLocal);
  const overTotalPersons = boatCapacityAboveTotalPersons(boat.capacity, boat.certifiedTotalPersons);
  // The yard window while it is ahead or under way (loop 5, row 5); a past
  // one says nothing.
  const yard =
    boat.outOfServiceFrom && boat.outOfServiceUntil && boat.outOfServiceUntil >= todayLocal
      ? {
          dates: formatCalendarDateRange(boat.outOfServiceFrom, boat.outOfServiceUntil, locale),
          reason: boat.outOfServiceReason,
        }
      : null;
  if (papers.length === 0 && !overTotalPersons && !yard) return null;
  return (
    <ul className="w-full space-y-1 text-base sm:basis-full">
      {yard ? (
        <li className={PAPER_INK.warning}>
          {yard.reason
            ? t("boats.outOfServiceLine", { dates: yard.dates, reason: yard.reason })
            : t("boats.outOfServiceLineNoReason", { dates: yard.dates })}
        </li>
      ) : null}
      {overTotalPersons ? (
        <li className="font-medium text-danger">
          {t("boats.capacityAboveTotalPersons", {
            capacity: boat.capacity,
            limit: boat.certifiedTotalPersons ?? 0,
          })}
        </li>
      ) : null}
      {papers.map((notice) => (
        <li
          key={notice.code === "paper" ? notice.paper : notice.code}
          className={PAPER_INK[boatSafetyNoticeTone(notice)]}
        >
          {boatSafetyNoticeText(t, locale, notice)}
        </li>
      ))}
    </ul>
  );
}
