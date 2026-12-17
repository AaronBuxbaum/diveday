import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import type { Permission } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";

/**
 * **A register's write gate** (glossary "Register and setting"):
 * each register (boats, trip tags) passes its own live-roles check, so a
 * demoted staffer loses it on their next request rather than at next sign-in.
 * A refusal goes to Settings, where the not-authorized notice is read, the way
 * every settings write has refused; the redirect throws, so a caller cannot
 * forget to act on it.
 */
export async function registerBlock(
  session: { user: { shopId: string; personId: string; shopSlug: string } },
  permission: Permission,
): Promise<void> {
  if (await canPerson(await getDb(), session.user.shopId, session.user.personId, permission))
    return;
  const settings = shopPath(session.user.shopSlug, "settings");
  revalidateAndRedirect(settings, noticeUrl(settings, "not-authorized"));
}
