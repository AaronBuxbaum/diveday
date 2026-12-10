import { getCookieCache } from "better-auth/cookies";
import { z } from "zod";
import { authSecret } from "@/lib/accounts/auth-secret";
import { ALL_ROLES } from "@/lib/accounts/authz";
import { runtimeMode } from "@/lib/platform/runtime-mode";

const cachedSessionSchema = z.object({
  id: z.string(),
  shopId: z.string(),
  shopSlug: z.string(),
  roles: z.array(z.enum(ALL_ROLES)),
});

export type CachedSession = z.infer<typeof cachedSessionSchema>;

/**
 * The session snapshot in better-auth's short-lived cookie cache
 * (`better-auth.session_data`), or `null` when it is absent, unreadable or
 * past its own `maxAge`.
 *
 * One reader for both of its consumers, so they cannot disagree about whether
 * the cache is warm: the edge proxy, which reads it for its convenience
 * redirects (`src/proxy.ts`), and the server-side session read, which rewrites
 * it only when this says it is cold or stale (`src/db/accounts/auth.ts`).
 * Never a security decision: the session row is.
 *
 * `isSecure` follows `buildAuth().advanced.useSecureCookies`: the e2e fleet
 * uses unprefixed cookies over loopback HTTP, and better-auth otherwise
 * defaults this reader to the production `__Secure-` name.
 */
export async function readSessionCookieCache(
  source: Request | Headers,
): Promise<CachedSession | null> {
  const cache = await getCookieCache(source, {
    secret: authSecret,
    strategy: "jwe",
    isSecure: runtimeMode().secureSessionCookies,
  }).catch(() => null);
  const parsed = cachedSessionSchema.safeParse(cache?.session);
  return parsed.success ? parsed.data : null;
}
