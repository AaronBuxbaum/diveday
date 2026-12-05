"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { getDb } from "@/db/client";
import { type GroupFieldError, parseJoinForm } from "@/features/groups/group-forms";
import { joinAsDiver } from "@/features/groups/group-list";
import { requestLocale } from "@/i18n/request";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type JoinState = {
  errors?: Partial<Record<"fullName" | "email", GroupFieldError>>;
  rateLimited?: boolean;
  full?: boolean;
  values?: { fullName: string; email: string };
};

/**
 * A diver adds themselves through the shared link. They are emailed their own
 * link either way, and go straight to their answers unless that address
 * already has answers saved: those open only from the diver's own inbox.
 */
export async function joinGroupAction(
  token: string,
  _prev: JoinState,
  formData: FormData,
): Promise<JoinState> {
  const values = {
    fullName: String(formData.get("fullName") ?? "").slice(0, 400),
    email: String(formData.get("email") ?? "").slice(0, 400),
  };
  const allowed = await checkRateLimit(
    rateLimitKey("group-list-join", await clientIp()),
    RATE_LIMITS.groupListJoinByIp,
  );
  if (!allowed.allowed) return { rateLimited: true, values };
  const parsed = parseJoinForm(values);
  if (!parsed.ok) return { errors: parsed.errors, values };
  const joined = await joinAsDiver(await getDb(), {
    token,
    ...parsed.data,
    locale: await requestLocale(),
  });
  if (!joined) redirect(`/join/${token}`);
  if (joined.outcome === "full") return { full: true, values };
  after(joined.send);
  redirect(joined.diverToken ? `/answers/${joined.diverToken}` : `/join/${token}/sent`);
}
