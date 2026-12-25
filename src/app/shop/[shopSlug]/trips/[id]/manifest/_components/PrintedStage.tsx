import { groupLabelClass } from "@/components/ui/group-label";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { STAGE_WORD_KEYS, type TripStage } from "@/lib/trips/trip-stages";
import type { StageStripFacts } from "./StageStrip";

/**
 * The packet prints the current stage label and recorded line without the interactive `StageStrip`
 * (`ManifestPaper`). With no current stage, there is nothing to print.
 */
export function PrintedStage({
  current,
  recordedLine,
  homeNotCounted,
  t,
}: Pick<StageStripFacts, "recordedLine" | "homeNotCounted"> & {
  current: TripStage | null;
  t: StaffTranslator;
}) {
  if (!current) return null;
  return (
    <section aria-label={t("manifest.stage.legend")}>
      <h2 className={groupLabelClass()}>{t("manifest.stage.legend")}</h2>
      <p className="mt-2 text-base font-semibold">{t(STAGE_WORD_KEYS[current])}</p>
      {recordedLine ? <p className="mt-1 text-sm text-muted tabular-nums">{recordedLine}</p> : null}
      {homeNotCounted && current === "home" ? (
        <p className="mt-1 text-sm font-semibold">
          {t("manifest.stage.homeNotCounted", { count: homeNotCounted })}
        </p>
      ) : null}
    </section>
  );
}
