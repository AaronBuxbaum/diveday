import {
  EmergencyReferenceCard,
  type EmergencyReferenceCopy,
} from "@/components/EmergencyReferenceCard";
import type { DepartureKitRecord } from "@/db/safety/boat-safety";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { DepartureEmergencyReference } from "@/lib/safety/emergency-reference";
import { calendarDateToUtcMidnight } from "@/lib/time/calendar-date";
import { formatDateWithYear } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { scopedId } from "@/lib/trips/element-id";

/**
 * The procedure, above the shop's numbers. It does not depend on them: the radio call comes first
 * and needs no number, because the shop's own numbers may not be printed.
 */
export function PrintedMissingProcedure({
  t,
  headingId,
}: {
  t: StaffTranslator;
  /** Unique per departure: the day's paper prints several manifests. */
  headingId: string;
}) {
  return (
    <section aria-labelledby={headingId} className="mt-4">
      <h2 id={headingId} className="text-base font-semibold">
        {t("print.packet.missingHeading")}
      </h2>
      <p className="mt-1 text-sm">{t("print.packet.missing")}</p>
    </section>
  );
}

/**
 * The register's facts about this departure's kit, as one line: the units aboard by their labels,
 * and the newest oxygen kit service.
 */
export function printedKitRegister(
  record: DepartureKitRecord | null,
  t: StaffTranslator,
  locale: string,
): string | null {
  if (!record) return null;
  const units = [...record.oxygenKits, ...record.firstAidKits];
  if (units.length === 0) return null;
  const kits = cachedListFormat(locale, { type: "conjunction" }).format(units);
  if (!record.oxygenServicedOn) {
    return t("print.packet.kitRegister", { kits, boat: record.boatName });
  }
  return t("print.packet.kitRegisterServiced", {
    kits,
    boat: record.boatName,
    // A calendar date with no instant in it: formatted through UTC midnight.
    date: formatDateWithYear(calendarDateToUtcMidnight(record.oxygenServicedOn), locale, "UTC"),
  });
}

/**
 * Ruled blanks to fill in by hand, under the shop's numbers, with the register's line above them
 * when it holds anything.
 */
export function PrintedKitBlanks({
  t,
  headingId,
  register = null,
}: {
  t: StaffTranslator;
  /** Unique per departure: the day's paper prints several manifests. */
  headingId: string;
  register?: string | null;
}) {
  const lines: string[][] = [
    [t("print.packet.oxygenKept")],
    [t("print.packet.firstAidKept")],
    [t("print.packet.lastChecked"), t("print.packet.oxygenPressure")],
  ];
  return (
    <section aria-labelledby={headingId} className="mt-4">
      <h2 id={headingId} className="text-base font-semibold">
        {t("print.packet.kitHeading")}
      </h2>
      {register ? <p className="mt-1 text-sm">{register}</p> : null}
      <dl className="mt-2 space-y-3 text-sm">
        {lines.map((labels) => (
          // A `dl` row may hold several term and blank pairs, and no deeper
          // wrapper: each pair is a `dt` and its own growing `dd`.
          <div key={labels.join("|")} className="flex items-end gap-2">
            {labels.flatMap((label, index) => [
              <dt key={`${label}-term`} className={index > 0 ? "shrink-0 ps-2" : "shrink-0"}>
                {label}
              </dt>,
              <dd key={`${label}-value`} className="min-w-0 flex-1">
                <span data-print-blank className="block h-5 border-b border-border-strong" />
              </dd>,
            ])}
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * Print-only composition: missing-diver procedure, emergency reference, and kit lines for this
 * departure's boat and register.
 */
export function PrintedBoatPaper({
  idPrefix,
  reference,
  emergencyCopy,
  t,
  kitRegister,
}: {
  /** Scopes the three headings: the day's paper prints several manifests. */
  idPrefix: string | undefined;
  reference: DepartureEmergencyReference;
  emergencyCopy: EmergencyReferenceCopy;
  t: StaffTranslator;
  kitRegister: string | null;
}) {
  return (
    <div className="break-inside-avoid">
      <PrintedMissingProcedure
        t={t}
        headingId={scopedId(idPrefix, "missing-procedure-print-heading")}
      />
      <EmergencyReferenceCard
        headingId={scopedId(idPrefix, "emergency-reference-print-heading")}
        reference={reference}
        copy={emergencyCopy}
      />
      <PrintedKitBlanks
        t={t}
        register={kitRegister}
        headingId={scopedId(idPrefix, "kit-blanks-print-heading")}
      />
    </div>
  );
}
