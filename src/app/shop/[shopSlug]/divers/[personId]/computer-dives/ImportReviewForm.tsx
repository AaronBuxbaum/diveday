import type { Dispatch, SubmitEvent } from "react";
import { buttonClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { ChoiceRow, controlClass, Field } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { StaffMessageKey, StaffMessages, StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { keysOf } from "@/lib/platform/typed-record";
import { diveHeading, Fact, PreviewFacts, RecordDetails } from "./ComputerRecord";
import type { ImportReview, ImportReviewEvent } from "./import-review";

const FILE_ERROR_KEYS = {
  unsupported_fit: "computerDives.fileErrorCodes.unsupported_fit",
  unknown_units: "computerDives.fileErrorCodes.unknown_units",
  unsafe_xml: "computerDives.fileErrorCodes.unsafe_xml",
  file_too_large: "computerDives.fileErrorCodes.file_too_large",
  limit_exceeded: "computerDives.fileErrorCodes.limit_exceeded",
  invalid_reference: "computerDives.fileErrorCodes.invalid_reference",
  invalid_csv: "computerDives.fileErrorCodes.invalid_csv",
  invalid_options: "computerDives.fileErrorCodes.invalid_options",
  invalid_zip: "computerDives.fileErrorCodes.invalid_zip",
  unsafe_zip: "computerDives.fileErrorCodes.unsafe_zip",
  zip_limit_exceeded: "computerDives.fileErrorCodes.zip_limit_exceeded",
  no_dives: "computerDives.fileErrorCodes.no_dives",
} as const satisfies Record<
  keyof StaffMessages["computerDives"]["fileErrorCodes"],
  StaffMessageKey
>;

function fileErrorText(t: StaffTranslator, error: string | null | undefined): string {
  const code = keysOf(FILE_ERROR_KEYS).find((known) => known === error?.replace("archive", "zip"));
  return t(code ? FILE_ERROR_KEYS[code] : "computerDives.fileError");
}

function focusOnArrival(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

/** What the chosen files hold, dive by dive, before any of it is written to the record. */
export function ImportReviewForm({
  review,
  changeReview,
  personName,
  pending,
  ready,
  onCommit,
  reset,
}: {
  review: ImportReview;
  changeReview: Dispatch<ImportReviewEvent>;
  personName: string;
  pending: boolean;
  ready: boolean;
  onCommit: (event: SubmitEvent<HTMLFormElement>) => void;
  reset: () => void;
}) {
  const t = useStaffTranslations();
  const failedFiles = review.preview.files.filter((file) => file.error);
  return (
    <section aria-labelledby="computer-preview" className="space-y-5">
      <h2 id="computer-preview" tabIndex={-1} ref={focusOnArrival} className={SECTION_TITLE_CLASS}>
        {t("computerDives.previewHeading")}
      </h2>
      <p className="text-sm text-muted">{t("computerDives.previewOnly")}</p>
      <dl className="text-sm">
        <dt className="text-muted">{t("computerDives.target")}</dt>
        <dd className="font-medium">{review.preview.personName}</dd>
      </dl>
      {failedFiles.length > 0 ? (
        <div>
          <h3 className="font-medium">{t("computerDives.fileErrors")}</h3>
          <ul className="list-inside list-disc text-sm text-warning-strong">
            {byPlace(failedFiles, (file) => (
              <li>
                {file.name}: {fileErrorText(t, file.error)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <form onSubmit={onCommit} className="space-y-6">
        <p className="text-sm text-muted">{t("computerDives.selectionHint")}</p>
        {byPlace(review.preview.dives, (dive, index) => (
          <ReviewedDive {...{ dive, index, review, changeReview, pending }} />
        ))}
        <ChoiceRow
          type="checkbox"
          checked={review.confirmed}
          disabled={pending}
          onChange={(event) =>
            changeReview({
              type: "targetConfirmed",
              on: event.target.checked,
              requestKey: crypto.randomUUID(),
            })
          }
        >
          {t("computerDives.confirmTarget")} <strong>{personName}</strong>
        </ChoiceRow>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={pending || !ready}
            className={buttonClass({ variant: "secondary" })}
          >
            {pending
              ? t("computerDives.busy")
              : review.result
                ? t("computerDives.retry")
                : t("computerDives.commit")}
          </button>
          <TapButton
            onClick={reset}
            disabled={pending}
            className={buttonClass({ variant: "secondary" })}
          >
            {review.result ? t("computerDives.importMore") : t("computerDives.cancel")}
          </TapButton>
        </div>
        {review.result ? (
          <div role="status" className="space-y-2">
            <p className="font-medium">{t("computerDives.done")}</p>
            <dl className="flex flex-wrap gap-6">
              <Fact label={t("computerDives.imported")} value={review.result.imported} />
              <Fact label={t("computerDives.skipped")} value={review.result.skipped} />
              <Fact
                label={t("computerDives.fileErrors")}
                value={review.preview.files.filter((file) => file.error !== null).length}
              />
            </dl>
          </div>
        ) : null}
      </form>
    </section>
  );
}

function ReviewedDive({
  dive,
  index,
  review,
  changeReview,
  pending,
}: {
  dive: ImportReview["preview"]["dives"][number];
  index: number;
  review: ImportReview;
  changeReview: Dispatch<ImportReviewEvent>;
  pending: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <ChoiceRow
        type="checkbox"
        checked={review.selected.has(dive.key)}
        disabled={pending || dive.duplicate === "exact"}
        onChange={(event) =>
          changeReview({
            type: "selected",
            key: dive.key,
            on: event.target.checked,
            requestKey: crypto.randomUUID(),
          })
        }
      >
        {t("computerDives.selected")}: {diveHeading(t, dive.record)}
      </ChoiceRow>
      {dive.duplicate ? (
        <p className="text-sm text-warning-strong">
          {dive.duplicate === "exact" ? t("computerDives.exact") : t("computerDives.possible")}
        </p>
      ) : null}
      <PreviewFacts record={dive.record} />
      <details>
        <summary className="min-h-11 cursor-pointer py-2 font-medium">
          {t("computerDives.details")}
        </summary>
        <div className="py-4">
          <RecordDetails record={dive.record} />
        </div>
      </details>
      {review.selected.has(dive.key) ? (
        <div className="space-y-3">
          <p className="text-sm text-muted">{t("computerDives.keepZone")}</p>
          {dive.record.offsetMinutes === null && dive.record.localStart !== null ? (
            <Field
              label={t("computerDives.offset")}
              htmlFor={`offset-${index}`}
              description={t("computerDives.offsetHint")}
            >
              <input
                id={`offset-${index}`}
                type="number"
                min={-840}
                max={840}
                step={1}
                className={controlClass}
                value={review.offsets[dive.key] ?? ""}
                disabled={pending}
                onChange={(event) =>
                  changeReview({
                    type: "offsetTyped",
                    key: dive.key,
                    offset: event.target.value,
                    requestKey: crypto.randomUUID(),
                  })
                }
              />
            </Field>
          ) : null}
          <ChoiceRow
            type="checkbox"
            checked={review.reviewed.has(dive.key)}
            disabled={pending}
            onChange={(event) =>
              changeReview({
                type: "reviewed",
                key: dive.key,
                on: event.target.checked,
                requestKey: crypto.randomUUID(),
              })
            }
          >
            {t("computerDives.confirmZone")}
          </ChoiceRow>
        </div>
      ) : null}
    </div>
  );
}
