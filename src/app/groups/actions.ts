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
import { requestLocale } from "@/i18n/request";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type GroupStartState = {
  errors?: Partial<Record<StartField, GroupFieldError>>;
  rateLimited?: boolean;
  values?: Partial<Record<StartField, string>>;
};

/**
 * Makes a trip leader's group list and emails them its link. Public: no
 * session, so the per-IP bucket is the guard, and the only address that ever
 * gets mail from here is the one typed into this form.
 */
export async function startGroupListAction(
  _prev: GroupStartState,
  formData: FormData,
): Promise<GroupStartState> {
  const values = Object.fromEntries(
    START_FIELDS.map((field) => {
      const value = formData.get(field);
      return [field, typeof value === "string" ? value.slice(0, 400) : ""];
    }),
  ) as Record<StartField, string>;
  const allowed = await checkRateLimit(
    rateLimitKey("group-list-start", await clientIp()),
    RATE_LIMITS.groupListStartByIp,
  );
  if (!allowed.allowed) return { rateLimited: true, values };
  const parsed = parseStartForm(values);
  if (!parsed.ok) return { errors: parsed.errors, values };
  const db = await getDb();
  const started = await startGroupList(db, { ...parsed.data, locale: await requestLocale() });
  after(started.sendLeaderMail);
  redirect("/groups/sent");
}
