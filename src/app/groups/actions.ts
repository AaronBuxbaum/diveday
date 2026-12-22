"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { getDb } from "@/db/client";
import {
  type GroupFieldError,
  parseStartForm,
  START_FIELDS,
  type StartField,
} from "@/features/groups/group-forms";
import { startGroupList } from "@/features/groups/group-list";
import { definePublicAnswer } from "@/features/platform/public-action";
import { requestLocale } from "@/i18n/request";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

export type GroupStartState = {
  errors?: Partial<Record<StartField, GroupFieldError>>;
  rateLimited?: boolean;
  values?: Partial<Record<StartField, string>>;
};

function typed(form: FormData): Record<StartField, string> {
  return Object.fromEntries(
    START_FIELDS.map((field) => {
      const value = form.get(field);
      return [field, typeof value === "string" ? value.slice(0, 400) : ""];
    }),
  ) as Record<StartField, string>;
}

/** Makes a trip leader's group list and emails them its link. */
export const startGroupListAction = definePublicAnswer({
  takes: "state",
  limits: [{ bucket: "group-list-start", config: RATE_LIMITS.groupListStartByIp, per: "address" }],
  limited: ({ form }): GroupStartState => ({ rateLimited: true, values: typed(form) }),
  run: async (_input, { form }): Promise<GroupStartState> => {
    const values = typed(form);
    const parsed = parseStartForm(values);
    if (!parsed.ok) return { errors: parsed.errors, values };
    const db = await getDb();
    const started = await startGroupList(db, { ...parsed.data, locale: await requestLocale() });
    after(started.sendLeaderMail);
    redirect("/groups/sent");
  },
});
