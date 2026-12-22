"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, useState } from "react";
import { useFormStatus } from "react-dom";
import { describeImageProblem, IMAGE_ACCEPT } from "@/components/ImageFileInput";
import { PersonAvatar } from "@/components/PersonAvatar";
import { ErrorToast, Toast } from "@/components/Toast";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_IMAGE_MB } from "@/lib/platform/image-limits";

function PickButton({
  hasPhoto,
  name,
  photoPath,
}: {
  hasPhoto: boolean;
  name: string;
  photoPath: string | null;
}) {
  const { pending } = useFormStatus();
  const t = useStaffTranslations();
  const label = hasPhoto ? t("divers.header.photoChange") : t("divers.header.photoAdd");
  const [error, setError] = useState<string | null>(null);
  function onChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    if (files.length === 0) return;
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
    input.form?.requestSubmit();
  }
  return (
    <>
      <label
        className="inline-flex cursor-pointer rounded-full has-[:focus-visible]:focus-ring"
        title={label}
      >
        <PersonAvatar name={name} photoPath={photoPath} size="lg" />
        <input
          type="file"
          name="photo"
          accept={IMAGE_ACCEPT}
          disabled={pending}
          onChange={onChange}
          aria-label={label}
          className="sr-only"
        />
      </label>
      {error ? <ErrorToast message={error} /> : null}
    </>
  );
}

/** The avatar opens the picker and uploads as soon as a photo is chosen. */
export function DiverPhotoControl({
  name,
  photoPath,
  action,
}: {
  name: string;
  photoPath: string | null;
  action: (formData: FormData) => Promise<boolean>;
}) {
  const router = useRouter();
  const t = useStaffTranslations();
  const [outcome, setOutcome] = useState<"saved" | "error" | null>(null);
  return (
    <>
      <form
        action={async (data) => {
          try {
            const ok = await action(data);
            setOutcome(ok ? "saved" : "error");
            if (ok) router.refresh();
          } catch {
            setOutcome("error");
          }
        }}
      >
        <PickButton hasPhoto={Boolean(photoPath)} name={name} photoPath={photoPath} />
      </form>
      {outcome === "saved" ? (
        <Toast message={t("divers.header.photoSaved")} />
      ) : outcome === "error" ? (
        <ErrorToast message={t("divers.header.photoError")} />
      ) : null}
    </>
  );
}
