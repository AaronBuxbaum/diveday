"use server";

import { getDb } from "@/db/client";
import { parseAnswersForm } from "@/features/groups/group-forms";
import { recordDiverAnswers } from "@/features/groups/group-list";
import { defineTokenAction, go, linkDoor } from "@/features/platform/token-action";

/**
 * A diver saves their answers. Any of them may be blank, so a half-filled
 * form saves too and the diver comes back to it by the same link.
 */
export const saveAnswersAction = defineTokenAction({
  door: linkDoor,
  run: async (token, _input, { form: formData }) => {
    const form: Record<string, string | string[]> = {};
    for (const key of new Set(formData.keys())) {
      const values = formData.getAll(key).map((value) => String(value).slice(0, 400));
      form[key] = values.length > 1 ? values : (values[0] ?? "");
    }
    const parsed = parseAnswersForm(form);
    if (!parsed.ok) {
      const [field, code] = Object.entries(parsed.errors)[0] ?? [];
      return go(`/answers/${token}?error=${field}-${code}`);
    }
    const saved = await recordDiverAnswers(await getDb(), token, parsed.data);
    return go(saved ? `/answers/${token}?saved=${saved.status}` : `/answers/${token}`);
  },
});
