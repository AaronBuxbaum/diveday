"use client";

import { type ChangeEvent, useState } from "react";
import { useFormStatus } from "react-dom";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { describeImageProblem, IMAGE_ACCEPT } from "@/components/ImageFileInput";
import { ErrorToast } from "@/components/Toast";
import { useUploadPreview } from "@/components/use-upload-preview";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_IMAGE_MB } from "@/lib/platform/image-limits";

/**
 * **One control that picks and uploads, drawn as the next cell of the photo
 * grid it adds to.** A gallery that saves itself (the crew photos on a returned
 * departure) used to stack a caption, a "Choose a photo" button and a separate
 * "Upload photo" button: three things to read for one act, and the second
 * button did nothing until the first had been used. Picking a photo *is* the
 * decision, so the pick submits the form, and while it travels the tile shows
 * the photo itself, dimmed, under "Uploading photo…". An empty gallery is this
 * one dashed tile, which is its own empty state.
 *
 * Use it only where a form exists to send one photo. A photo that rides a
 * larger form's own save (a course hero, a site map) keeps `ImageFileInput`,
 * because there the pick is one answer among many and must not submit.
 *
 * It must render inside the `<form>` it submits: `useFormStatus` reads that
 * form, and `requestSubmit()` finds it through the input. The anatomy is
 * `ImageFileInput`'s: the input `sr-only` inside the `<label>` that is the
 * visible control, so the tile is one tab stop and draws the ring from
 * `has-[:focus-visible]`. The same early refusal applies, and the server still
 * re-validates on receipt.
 */
export function ImageUploadTile({ id, name }: { id?: string; name: string }) {
  const t = useStaffTranslations();
  const { pending } = useFormStatus();
  const [error, setError] = useState<string | null>(null);
  const { preview, showPreview } = useUploadPreview(pending);

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    const [file] = files;
    if (!file) return;
    const problem = describeImageProblem(files, undefined, {
      wrongTypeSuffix: t("shared.imageInput.wrongTypeSuffix"),
      tooBigSuffix: t("shared.imageInput.tooBigSuffix", { maxMb: MAX_IMAGE_MB }),
    });
    if (problem) {
      input.value = "";
      setError(problem);
      return;
    }
    setError(null);
    showPreview(file);
    input.form?.requestSubmit();
  }

  return (
    <div>
      <label
        className={`relative flex aspect-square w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-panel border border-dashed border-border-strong p-3 text-center text-sm font-medium text-primary has-[:focus-visible]:focus-ring ${
          pending ? "cursor-progress" : "cursor-pointer hover:bg-foreground/8"
        }`}
      >
        {pending && preview ? (
          // A blob URL of the reader's own file: there is nothing for
          // `next/image` to optimise, and it would refuse the scheme.
          // biome-ignore lint/performance/noImgElement: local blob preview
          <img
            src={preview}
            alt=""
            className="absolute inset-0 size-full object-cover opacity-40"
          />
        ) : null}
        {pending ? null : <DiveDayIcon name="plus" className="relative size-6" />}
        <span className="relative" aria-live="polite">
          {pending ? t("closeout.crewPhotos.adding") : t("closeout.crewPhotos.add")}
        </span>
        <input
          id={id}
          type="file"
          name={name}
          required
          accept={IMAGE_ACCEPT}
          disabled={pending}
          onChange={handleChange}
          className="sr-only"
        />
      </label>
      {error ? <ErrorToast message={error} /> : null}
    </div>
  );
}
