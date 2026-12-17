import { auth } from "@/db/accounts/auth";
import { isStaff } from "@/lib/accounts/authz";
import { shopPath } from "@/lib/platform/staff-notices";
import { shopSlugFromStaffUrl } from "@/lib/public-site/public-routes";

/**
 * A staffer who misses inside `/shop/**` goes back to their own shop (from the session, never the URL's
 * slug, which may be the one they were just refused), not the marketing site. The slug is held to the
 * slug charset.
 */
export async function staffHomeSlug(path: string | null): Promise<string | null> {
  if (!shopSlugFromStaffUrl(path)) return null;
  const session = await auth();
  if (!session?.user || !isStaff(session.user.roles)) return null;
  return shopSlugFromStaffUrl(shopPath(session.user.shopSlug));
}
