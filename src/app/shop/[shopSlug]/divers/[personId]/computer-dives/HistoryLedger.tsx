import { EmptyState } from "@/components/EmptyState";
import { buttonClass } from "@/components/ui/button";
import { Field, textareaClassFor } from "@/components/ui/form";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { diveHeading, RecordDetails } from "./ComputerRecord";
import type { HistoryDive } from "./use-computer-dives";

export function HistoryLedger({
  canExport,
  history,
  pending,
  download,
  mutate,
}: {
  history: HistoryDive[];
  canExport: boolean;
  pending: boolean;
  download: (format: "json" | "csv") => void;
  mutate: (dive: HistoryDive, intent: "note" | "delete" | "restore", note?: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <section aria-labelledby="computer-history" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="computer-history" className={SECTION_TITLE_CLASS}>
          {t("computerDives.history")}
        </h2>
        {canExport && history.length > 0 ? (
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => download("json")}
              disabled={pending}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("computerDives.export")}
            </button>
            <button
              type="button"
              onClick={() => download("csv")}
              disabled={pending}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("computerDives.exportCsv")}
            </button>
          </div>
        ) : null}
      </div>
      {canExport && history.length > 0 ? (
        <p className="text-sm text-muted">
          {t("computerDives.exportHint")} {t("computerDives.exportCsvHint")}
        </p>
      ) : null}
      {!history.length ? (
        <EmptyState title={t("computerDives.empty")} titleAs="h3" icon={false} />
      ) : (
        history.map((dive) => (
          <details key={dive.id} className="border-t border-border">
            <summary className="min-h-12 cursor-pointer py-3 font-medium">
              {diveHeading(t, dive.record)}
              {dive.deletedAt ? ` · ${t("computerDives.deleted")}` : ""}
            </summary>
            <div className="space-y-6 pb-6">
              <RecordDetails record={dive.record} />
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = new FormData(event.currentTarget).get("annotation");
                  mutate(dive, "note", typeof value === "string" ? value : "");
                }}
                className="space-y-3"
              >
                <Field label={t("computerDives.notes")} htmlFor={`note-${dive.id}`}>
                  <textarea
                    key={dive.annotation}
                    id={`note-${dive.id}`}
                    name="annotation"
                    defaultValue={dive.annotation}
                    maxLength={2000}
                    rows={3}
                    className={textareaClassFor(3)}
                    disabled={pending}
                  />
                </Field>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="submit"
                    disabled={pending}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("computerDives.save")}
                  </button>
                  <button
                    type="button"
                    onClick={() => mutate(dive, dive.deletedAt ? "restore" : "delete")}
                    disabled={pending}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {dive.deletedAt ? t("computerDives.restore") : t("computerDives.delete")}
                  </button>
                </div>
              </form>
            </div>
          </details>
        ))
      )}
    </section>
  );
}
