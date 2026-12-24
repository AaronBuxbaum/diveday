"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { ImageFileInput } from "@/components/ImageFileInput";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { MAX_IMAGE_MB } from "@/lib/platform/image-limits";
import type { OwnPhotoState } from "../person-photo-actions";

export function OwnPhotoControl({
  photoUrl,
  hasPhoto,
  action,
  rateLimited,
}: {
  photoUrl: string | null;
  hasPhoto: boolean;
  action: (previous: OwnPhotoState, data: FormData) => Promise<OwnPhotoState>;
  rateLimited: string;
}) {
  const t = useTranslations("ready.ownPhoto");
  const [state, formAction] = useActionState(action, { outcome: null });
  const message =
    state.outcome === "saved"
      ? t("saved")
      : state.outcome === "rate_limited"
        ? rateLimited
        : state.outcome
          ? t("failed")
          : null;
  return (
    <form action={formAction} className="mt-4 space-y-3">
      {photoUrl ? (
        // The capability-scoped route checks every request; the shared image optimizer cannot.
        // biome-ignore lint/performance/noImgElement: the capability must reach the authenticated route without a shared optimizer.
        <img
          src={photoUrl}
          alt=""
          className="size-24 rounded-full border border-border object-cover"
          referrerPolicy="no-referrer"
        />
      ) : null}
      <ImageFileInput
        name="photo"
        shape="logo"
        copy={{
          choose: t("choose"),
          chooseAnother: t("chooseAnother"),
          wrongTypeSuffix: t("wrongTypeSuffix"),
          tooBigSuffix: t("tooBigSuffix", { maxMb: MAX_IMAGE_MB }),
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel={t("uploading")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("upload")}
        </SubmitButton>
        {hasPhoto ? (
          <SubmitButton
            name="remove"
            value="1"
            pendingLabel={t("uploading")}
            className={buttonClass({ variant: "link" })}
          >
            {t("remove")}
          </SubmitButton>
        ) : null}
      </div>
      <FormStatus tone={state.outcome === "saved" ? "success" : "danger"}>{message}</FormStatus>
    </form>
  );
}
