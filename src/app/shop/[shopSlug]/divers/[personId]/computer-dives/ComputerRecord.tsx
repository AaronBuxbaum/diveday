import { byPlace } from "@/components/ui/by-place";
import type { StaffMessageKey, StaffMessages, StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { ParsedComputerDive } from "@/lib/after-the-dive/computer-import";
import { keysOf } from "@/lib/platform/typed-record";

const WARNING_KEYS = {
  timezone_unknown: "computerDives.warningCodes.timezone_unknown",
  profile_absent: "computerDives.warningCodes.profile_absent",
  duration_unknown: "computerDives.warningCodes.duration_unknown",
  depth_unknown: "computerDives.warningCodes.depth_unknown",
  multiple_recordings: "computerDives.warningCodes.multiple_recordings",
  local_time_unknown: "computerDives.warningCodes.local_time_unknown",
  duration_elapsed: "computerDives.warningCodes.duration_elapsed",
  unmapped_fit_fields: "computerDives.warningCodes.unmapped_fit_fields",
  date_only: "computerDives.warningCodes.date_only",
} as const satisfies Record<keyof StaffMessages["computerDives"]["warningCodes"], StaffMessageKey>;

function warningText(t: StaffTranslator, warning: string): string {
  const code = keysOf(WARNING_KEYS).find((known) => known === warning);
  return code ? t(WARNING_KEYS[code]) : warning;
}

/** What names one recorded dive on its row: when it started, as far as it is known, and the device. */
export function diveHeading(t: StaffTranslator, record: ParsedComputerDive): string {
  const unknown = t("computerDives.unknown");
  const start = record.localStart ?? record.localDate ?? record.startInstant ?? unknown;
  return `${start} · ${record.device ?? unknown}`;
}

/** Date-only evidence has no local clock to preserve; retain original warning codes in exports. */
function visibleWarnings(record: ParsedComputerDive) {
  return record.warnings.filter(
    (warning) =>
      !(
        warning === "timezone_unknown" &&
        record.localStart === null &&
        record.warnings.includes("date_only")
      ),
  );
}

export function Fact({
  label,
  value,
}: {
  label: string;
  value: string | number | null | undefined;
}) {
  const t = useStaffTranslations();
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="break-words">{value ?? t("computerDives.unknown")}</dd>
    </div>
  );
}

/** A bounded polyline preserves the shape; exact samples remain in the authorized export. */
function Profile({ record }: { record: ParsedComputerDive }) {
  const t = useStaffTranslations();
  if (!record.samples.length)
    return <p className="text-sm text-muted">{t("computerDives.noProfile")}</p>;
  const maxSeconds = Math.max(1, ...record.samples.map((sample) => sample.seconds));
  const maxDepth = Math.max(1, ...record.samples.map((sample) => sample.depthMeters));
  const stride = Math.max(1, Math.ceil(record.samples.length / 400));
  const points = record.samples
    .filter((_, index) => index % stride === 0 || index === record.samples.length - 1)
    .map(
      (sample) =>
        `${10 + (sample.seconds / maxSeconds) * 580},${10 + (sample.depthMeters / maxDepth) * 160}`,
    )
    .join(" ");
  return (
    <figure>
      <figcaption className="text-sm font-medium">{t("computerDives.profile")}</figcaption>
      <svg
        role="img"
        aria-label={t("computerDives.profile")}
        viewBox="0 0 600 190"
        className="mt-2 w-full rounded-lg bg-surface-sunken"
      >
        <title>{t("computerDives.profile")}</title>
        <path d="M10 10V170H590" fill="none" stroke="currentColor" className="text-border-strong" />
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="text-primary"
        />
      </svg>
      <p className="flex justify-between text-sm text-muted">
        <span>
          {t("computerDives.seconds")}: 0–{maxSeconds}
        </span>
        <span>
          {t("computerDives.meters")}: 0–{maxDepth}
        </span>
      </p>
      <p className="text-sm text-muted">
        {t("computerDives.samples")}: {record.samples.length}
      </p>
    </figure>
  );
}

function SourceFacts({ record }: { record: ParsedComputerDive }) {
  const t = useStaffTranslations();
  return (
    <>
      {record.importSource ? (
        <Fact
          label={t("computerDives.chosenSource")}
          value={`${t(`computerDives.providers.${record.importSource.provider}.label`)} · ${t("computerDives.beta")}`}
        />
      ) : null}
      <Fact label={t("computerDives.source")} value={record.sourceFormat} />
      {record.archiveEntry ? (
        <Fact label={t("computerDives.zipEntry")} value={record.archiveEntry} />
      ) : null}
      {record.archiveIgnoredEntries !== undefined ? (
        <Fact label={t("computerDives.zipIgnored")} value={record.archiveIgnoredEntries} />
      ) : null}
      {record.localDate && !record.localStart ? (
        <>
          <Fact label={t("computerDives.localDate")} value={record.localDate} />
          <Fact label={t("computerDives.localStart")} value={t("computerDives.unknownTime")} />
        </>
      ) : null}
    </>
  );
}

export function RecordDetails({ record }: { record: ParsedComputerDive }) {
  const t = useStaffTranslations();
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {!record.localDate || record.localStart ? (
          <Fact label={t("computerDives.localStart")} value={record.localStart} />
        ) : null}
        <Fact
          label={t("computerDives.zone")}
          value={
            record.offsetMinutes === null
              ? null
              : `${t("computerDives.offset")}: ${record.offsetMinutes}`
          }
        />
        <Fact label={t("computerDives.instant")} value={record.startInstant} />
        <Fact label={t("computerDives.duration")} value={record.durationSeconds} />
        <Fact label={t("computerDives.depth")} value={record.maxDepthMeters} />
        <Fact label={t("computerDives.device")} value={record.device} />
        <Fact label={t("computerDives.deviceId")} value={record.deviceId} />
        <Fact label={t("computerDives.recordingIndex")} value={record.recordingIndex} />
        <SourceFacts record={record} />
        <Fact label={t("computerDives.sourceId")} value={record.sourceId} />
        <Fact
          label={t("computerDives.units")}
          value={
            Object.entries(record.sourceUnits)
              .filter(
                ([unit, value]) =>
                  value &&
                  (unit !== "depth" || record.maxDepthMeters !== null || record.samples.length > 0),
              )
              .map(([, value]) => value)
              .join(", ") || null
          }
        />
      </dl>
      <Profile record={record} />
      {record.gases.length ? (
        <div>
          <h3 className="font-medium">{t("computerDives.gases")}</h3>
          {record.gases.map((gas) => (
            <dl key={gas.id} className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Fact label={t("computerDives.gasId")} value={gas.id} />
              <Fact label={t("computerDives.oxygen")} value={gas.oxygenFraction} />
              <Fact label={t("computerDives.helium")} value={gas.heliumFraction} />
            </dl>
          ))}
        </div>
      ) : null}
      {record.tanks.length ? (
        <div>
          <h3 className="font-medium">{t("computerDives.tanks")}</h3>
          {byPlace(record.tanks, (tank) => (
            <dl className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Fact label={t("computerDives.gasId")} value={tank.gasId} />
              <Fact label={t("computerDives.volume")} value={tank.volumeLiters} />
              <Fact label={t("computerDives.startPressure")} value={tank.startPressureBar} />
              <Fact label={t("computerDives.endPressure")} value={tank.endPressureBar} />
            </dl>
          ))}
        </div>
      ) : null}
      {visibleWarnings(record).length ? (
        <div>
          <h3 className="font-medium">{t("computerDives.warnings")}</h3>
          <ul className="list-inside list-disc text-sm text-warning-strong">
            {visibleWarnings(record).map((warning) => (
              <li key={warning}>{warningText(t, warning)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function PreviewFacts({ record }: { record: ParsedComputerDive }) {
  const t = useStaffTranslations();
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SourceFacts record={record} />
        {record.startInstant !== null ? (
          <Fact label={t("computerDives.instant")} value={record.startInstant} />
        ) : null}
        <Fact
          label={t("computerDives.zone")}
          value={
            record.offsetMinutes === null
              ? null
              : `${t("computerDives.offset")}: ${record.offsetMinutes}`
          }
        />
        <Fact label={t("computerDives.duration")} value={record.durationSeconds} />
        <Fact label={t("computerDives.depth")} value={record.maxDepthMeters} />
        <Fact label={t("computerDives.samples")} value={record.samples.length} />
        <Fact
          label={t("computerDives.units")}
          value={
            Object.entries(record.sourceUnits)
              .filter(
                ([unit, value]) =>
                  value &&
                  (unit !== "depth" || record.maxDepthMeters !== null || record.samples.length > 0),
              )
              .map(([, value]) => value)
              .join(", ") || null
          }
        />
      </dl>
      {visibleWarnings(record).length ? (
        <ul className="list-inside list-disc text-sm text-warning-strong">
          {visibleWarnings(record).map((warning) => (
            <li key={warning}>{warningText(t, warning)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
