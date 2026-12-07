"use server";

import { changePrivatePersonPhoto } from "@/features/people/person-photo";
import { defineAnswer } from "@/features/platform/server-action";
import { diverBound, requireDiverActionContext } from "./action-helpers";

/** Live staff may add, replace, or remove a diver's portrait. */
export const savePersonPhotoAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId): Promise<boolean> => {
    const context = await requireDiverActionContext(ctx, personId, "invalid");
    const { db, staff } = context;
    const remove = ctx.form.get("remove") === "1";
    const file = ctx.form.get("photo");
    if (!remove && (!(file instanceof File) || file.size === 0)) {
      return false;
    }
    const result = await changePrivatePersonPhoto(db, {
      actor: {
        kind: "staff",
        shopId: staff.user.shopId,
        personId: context.personId,
        staffPersonId: staff.user.personId,
      },
      file:
        !remove && file instanceof File
          ? { filename: file.name, contentType: file.type, bytes: await file.arrayBuffer() }
          : null,
    });
    if (result !== "saved") {
      return false;
    }
    ctx.revalidate(ctx.path(), "layout");
    return true;
  },
});
