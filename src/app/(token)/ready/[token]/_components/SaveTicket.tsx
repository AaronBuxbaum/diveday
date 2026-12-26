"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import type { PostcardImage } from "@/lib/after-the-dive/postcard-image";
import { exportPostcard } from "./SavePostcard";

/**
 * **Save the booked ticket as a picture**, through the same
 * export the recap's postcard uses (`exportPostcard`): the share sheet on a
 * phone, a PNG download elsewhere. The picture holds the worded facts and no
 * link: this page's URL can cancel the booking, so what a diver sends a buddy
 * is an image (src/lib/after-the-dive/postcard-image.ts).
 */
export function SaveTicket({ postcard, fileName }: { postcard: PostcardImage; fileName: string }) {
  const t = useTranslations("recap.saveImage");
  const words = useTranslations("words");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");

  async function save() {
    setState("saving");
    try {
      await exportPostcard(postcard, fileName, { borrowMark: false });
      setState("idle");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      {state === "failed" ? <ErrorToast message={t("failed")} /> : null}
      <TapButton
        onClick={save}
        disabled={state === "saving"}
        aria-busy={state === "saving"}
        className={buttonClass({ variant: "secondary", size: "sm", busy: true })}
      >
        {state === "saving" ? words("busy.saving") : t("save")}
      </TapButton>
    </>
  );
}
