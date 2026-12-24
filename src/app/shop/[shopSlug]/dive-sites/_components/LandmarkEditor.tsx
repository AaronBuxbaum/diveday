"use client";

import { useId, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import {
  RepeatingItemCard,
  repeatingItemAddClass,
  repeatingItemRemoveClass,
} from "@/components/editor/RepeatingItemCard";
import { ImageFileInput } from "@/components/ImageFileInput";
import { StoredPhoto } from "@/components/StoredPhoto";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, textareaClassFor } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_IMAGE_MB } from "@/lib/platform/image-limits";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  DIVE_SITE_LANDMARK_KINDS,
  type DiveSiteLandmark,
  landmarkPhotoField,
  MAX_SITE_LANDMARKS,
} from "@/lib/sites/dive-site-landmarks";

/**
 * Shop-authored landmark notes post as JSON and are normalized by
 * `parseDiveSiteLandmarks`; refused submits restore the submitted list.
 */
// length-ok: over the limit when the rule was set
export function LandmarkEditor({ initialLandmarks }: { initialLandmarks: DiveSiteLandmark[] }) {
  const t = useStaffTranslations();
  const [landmarks, setLandmarks] = useState<DiveSiteLandmark[]>(initialLandmarks);
  // Keys stay with rows so removing an earlier row keeps a picked file with
  // its input; posted input names still follow the server's row index.
  const nextKey = useRef(initialLandmarks.length);
  const [keys, setKeys] = useState<number[]>(() => initialLandmarks.map((_, index) => index));
  const idPrefix = useId();
  const full = landmarks.length >= MAX_SITE_LANDMARKS;

  const update = (index: number, patch: Partial<DiveSiteLandmark>) =>
    setLandmarks((current) =>
      current.map((landmark, at) => (at === index ? { ...landmark, ...patch } : landmark)),
    );
  const removeRow = (index: number) => {
    setLandmarks((current) => current.filter((_, at) => at !== index));
    setKeys((current) => current.filter((_, at) => at !== index));
  };

  return (
    // The form's "Landmarks" section supplies the legend (ADR 20260827-the-shops-shelves).
    <div>
      <input type="hidden" name="landmarks" value={JSON.stringify(landmarks)} />

      {landmarks.length === 0 ? (
        // Nested inside a section, so no icon — same shared panel the field
        // guide and the route editor wear for the same state.
        <EmptyState title={t("diveSites.form.landmarks.empty")} icon={false} />
      ) : (
        <ul className="space-y-3">
          {landmarks.map((landmark, index) => (
            <RepeatingItemCard
              as="li"
              key={keys[index]}
              remove={
                <button
                  type="button"
                  aria-label={t("diveSites.form.landmarks.removeAriaLabel", {
                    name: landmark.name,
                  })}
                  onClick={() => removeRow(index)}
                  className={repeatingItemRemoveClass}
                >
                  {t("diveSites.form.landmarks.remove")}
                </button>
              }
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end">
                <Field
                  label={t("diveSites.form.landmarks.nameLabel")}
                  className="flex-1 sm:min-w-48"
                >
                  <input
                    required={Boolean(landmark.note.trim() || landmark.photoUrl)}
                    value={landmark.name}
                    onChange={(event) => update(index, { name: event.target.value })}
                    maxLength={80}
                    placeholder={t("diveSites.form.landmarks.namePlaceholder")}
                    className={controlClass}
                  />
                </Field>
                <Field
                  label={t("diveSites.form.landmarks.kindLabel")}
                  className="w-full sm:w-auto sm:min-w-40"
                >
                  <select
                    value={landmark.kind}
                    onChange={(event) => {
                      const kind = event.target.value;
                      if (isOneOf(DIVE_SITE_LANDMARK_KINDS, kind)) update(index, { kind });
                    }}
                    className={controlClass}
                  >
                    {DIVE_SITE_LANDMARK_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(`diveSites.form.landmarks.kinds.${kind}`)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field
                label={t("diveSites.form.landmarks.noteLabel")}
                hint={t("diveSites.form.optionalHint")}
                className="mt-4"
              >
                <textarea
                  value={landmark.note}
                  onChange={(event) => update(index, { note: event.target.value })}
                  rows={2}
                  maxLength={400}
                  placeholder={t("diveSites.form.landmarks.notePlaceholder")}
                  className={textareaClassFor(2)}
                />
              </Field>
              <Field
                label={t("diveSites.form.landmarks.photoLabel")}
                className="mt-4"
                group={Boolean(landmark.photoUrl)}
                htmlFor={landmark.photoUrl ? undefined : `${idPrefix}-photo-${keys[index]}`}
              >
                {landmark.photoUrl ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <StoredPhoto
                      src={landmark.photoUrl}
                      alt=""
                      className="h-24 w-36 rounded-inset border border-border"
                      sizes="144px"
                    />
                    <button
                      type="button"
                      onClick={() => update(index, { photoUrl: undefined })}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      {t("diveSites.form.landmarks.removePhoto")}
                    </button>
                  </div>
                ) : (
                  <div className="w-36">
                    <ImageFileInput
                      id={`${idPrefix}-photo-${keys[index]}`}
                      name={landmarkPhotoField(index)}
                      copy={{
                        choose: t("shared.imageInput.choose"),
                        chooseAnother: t("shared.imageInput.chooseAnother"),
                        wrongTypeSuffix: t("shared.imageInput.wrongTypeSuffix"),
                        tooBigSuffix: t("shared.imageInput.tooBigSuffix", { maxMb: MAX_IMAGE_MB }),
                      }}
                    />
                  </div>
                )}
              </Field>
            </RepeatingItemCard>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <button
          type="button"
          disabled={full}
          onClick={() => {
            setLandmarks((current) => [
              ...current,
              { name: "", kind: "pointOfInterest", note: "" },
            ]);
            setKeys((current) => [...current, nextKey.current++]);
          }}
          className={repeatingItemAddClass}
        >
          {t("diveSites.form.landmarks.add")}
        </button>
        {full ? (
          <p className="text-sm text-muted">
            {t("diveSites.form.landmarks.full", { max: MAX_SITE_LANDMARKS })}
          </p>
        ) : null}
      </div>
    </div>
  );
}
