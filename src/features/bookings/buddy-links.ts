/**
 * The buddy seat (ADR 20260908-one-hand, decision 6, lever W): a link counted, no reward.
 * No server imports: `src/proxy.ts` runs at the edge without `node:crypto`. The edge checks shape and shop; the booking action checks the signature (`buddy-tokens.ts`) before crediting.
 */

export const BUDDY_COOKIE = "diveday_via";

export const BUDDY_PARAM = "via";

/** The partners' attribution window (`REFERRAL_COOKIE_MAX_AGE`). */
export const BUDDY_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

export const BUDDY_COOKIE_PATH = "/s/";

/** A packed booking uuid and a truncated HMAC tag (`buddy-tokens.ts`). Fixed length and charset: the only validation the edge does. */
const BUDDY_REFERRAL_ID = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{16}$/;

/** Says nothing about whether it verifies. */
export function isBuddyReferralIdShape(candidate: string | null | undefined): boolean {
  return Boolean(candidate) && BUDDY_REFERRAL_ID.test(candidate as string);
}

/** Shop then id, as `referrals.ts` encodes: one cookie covers `/s/`, so shop B must not get shop A's referral. Checked server-side. */
export function encodeBuddyCookie(shopSlug: string, referralId: string): string {
  return `${shopSlug}:${referralId}`;
}

export function buddyReferralFromCookie(
  value: string | null | undefined,
  shopSlug: string,
): string | null {
  if (!value) return null;
  const separator = value.indexOf(":");
  if (separator < 0) return null;
  if (value.slice(0, separator) !== shopSlug) return null;
  const candidate = value.slice(separator + 1);
  return isBuddyReferralIdShape(candidate) ? candidate : null;
}

/** `getAll`, as `partnerFromSearchParams`: `get()` returns the first of a repeat, so `?via=a&via=b` could mean two things. */
export function buddyReferralFromSearchParams(params: URLSearchParams): string | null {
  const values = params.getAll(BUDDY_PARAM);
  if (values.length !== 1) return null;
  const candidate = values[0];
  return isBuddyReferralIdShape(candidate) ? (candidate as string) : null;
}
