"use server";

import { revalidatePath } from "next/cache";
import { seatOwnerFacts } from "@/features/boarding/ready-page";
import { changePrivatePersonPhoto } from "@/features/people/person-photo";
import { defineTokenAnswer } from "@/features/platform/token-action";
import { MAX_IMAGE_BYTES } from "@/lib/platform/storage";
import { readyAnswerDoor } from "./ready-doors";

export type OwnPhotoState = { outcome: "saved" | "invalid" | "failed" | "rate_limited" | null };

/** The capability is rechecked under the photo service's transaction, not trusted from this render. */
export const saveOwnPhotoAction = defineTokenAnswer({
  door: readyAnswerDoor,
  takes: "state",
  failed: { action: "own_photo", answer: (): OwnPhotoState => ({ outcome: "failed" }) },
  run: async (context, _input, { form: formData }): Promise<OwnPhotoState> => {
    if (!context.ok) return { outcome: context.reason };
    const { token } = context;
    if (!context.delivered || !seatOwnerFacts(context.data)) return { outcome: "invalid" };

    const remove = formData.get("remove") === "1";
    const selected = formData.get("photo");
    if (
      !remove &&
      (!(selected instanceof File) || selected.size === 0 || selected.size > MAX_IMAGE_BYTES)
    ) {
      return { outcome: "invalid" };
    }
    const file =
      !remove && selected instanceof File
        ? {
            filename: selected.name,
            contentType: selected.type,
            bytes: await selected.arrayBuffer(),
          }
        : null;
    const outcome = await changePrivatePersonPhoto(context.db, {
      actor: { kind: "readiness", token },
      file,
    });
    if (outcome === "saved") revalidatePath(`/ready/${token}`);
    return { outcome };
  },
});
