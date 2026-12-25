"use client";

import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FormStatus } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { CsvMapping, LogbookSource } from "./ComputerImportSetup";
import { HistoryLedger } from "./HistoryLedger";
import { ImportReviewForm } from "./ImportReviewForm";
import { type HistoryDive, useComputerDives } from "./use-computer-dives";

export function ComputerDives({
  canExport = false,
  shopSlug,
  personId,
  personName,
  history,
}: {
  canExport?: boolean;
  shopSlug: string;
  personId: string;
  personName: string;
  history: HistoryDive[];
}) {
  const t = useStaffTranslations();
  const {
    source,
    review,
    changeReview,
    error,
    saved,
    pending,
    fileInput,
    reset,
    onPreview,
    ready,
    onCommit,
    mutate,
    download,
  } = useComputerDives(personId);
  // Upload, review and history own independent actions.
  return (
    <div className="mt-6 space-y-10">
      {error > 0 ? <FormStatus occurrenceKey={error}>{t("computerDives.error")}</FormStatus> : null}
      {saved > 0 ? (
        <FormStatus tone="success" occurrenceKey={saved}>
          {t("computerDives.saved")}
        </FormStatus>
      ) : null}
      <section className="space-y-5">
        <p>{t("computerDives.intro")}</p>
        <LogbookSource source={source} disabled={pending || review !== null} />
        <p className="text-sm text-muted">{t("computerDives.formats")}</p>
        <a
          href={`/shop/${shopSlug}/divers/${personId}/computer-dives/template`}
          download
          className={buttonClass({ variant: "secondary" })}
        >
          {t("computerDives.template")}
        </a>
        <p className="text-sm text-muted">{t("computerDives.zipHint")}</p>
        <form onSubmit={onPreview} className="space-y-4">
          <Field
            label={t("computerDives.files")}
            htmlFor="computer-files"
            description={t("computerDives.limit")}
          >
            <input
              ref={fileInput}
              id="computer-files"
              type="file"
              multiple
              disabled={pending || review !== null}
              className={controlClass}
              onChange={(event) => source.chooseFiles(Array.from(event.target.files ?? []))}
            />
          </Field>
          <CsvMapping source={source} disabled={pending || review !== null} />
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              className={buttonClass({ variant: "secondary" })}
              disabled={pending || !source.files.length || review !== null || !source.valid}
            >
              {pending ? t("computerDives.busy") : t("computerDives.preview")}
            </button>
          </div>
        </form>
      </section>
      {review ? (
        <ImportReviewForm
          {...{ review, changeReview, personName, pending, ready, onCommit, reset }}
        />
      ) : null}
      <HistoryLedger
        canExport={canExport}
        history={history}
        pending={pending}
        download={download}
        mutate={mutate}
      />
    </div>
  );
}
