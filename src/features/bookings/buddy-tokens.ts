import { isBuddyReferralIdShape } from "@/features/bookings/buddy-links";
import { authSecret } from "@/lib/accounts/auth-secret";
import { readEnv } from "@/lib/platform/env";
import { deriveLabelKey, signPayload, tagMatches } from "@/lib/platform/signed-token";
import { isUuid } from "@/lib/platform/uuid";

/**
 * The signing half of the buddy seat; Node only (see `./buddy-links.ts`).
 * Non-secret: printed in forwarded recaps, so it authorizes nothing but a referral credit. Signed so a bare booking id cannot probe existence or credit unlinked bookings; stateless instead of a lookup table.
 * The packed booking id becomes public; nothing public accepts a bare booking id. No issued-at, never expires: a link that stopped counting would look unused.
 */

const BUDDY_PURPOSE = "buddy:";

const TAG_LENGTH = 16;

function buddySecret(): string {
  const dedicated = readEnv("BUDDY_LINK_SECRET");
  if (dedicated) return dedicated;
  if (!authSecret) throw new Error("AUTH_SECRET is required to sign buddy links.");
  return deriveLabelKey(authSecret, "diveday-buddy-link").toString("base64url");
}

function tagFor(bookingId: string): string {
  return signPayload(buddySecret(), `${BUDDY_PURPOSE}${bookingId}`).slice(0, TAG_LENGTH);
}

export function buddyReferralId(bookingId: string): string {
  const packed = Buffer.from(bookingId.replaceAll("-", ""), "hex").toString("base64url");
  return `${packed}.${tagFor(bookingId)}`;
}

/** Junk is ignored, not refused: a mangled link still books a seat, credited to nobody. */
export function bookingIdFromBuddyReferral(candidate: string | null | undefined): string | null {
  // Shape first, so nothing unbounded reaches the hash.
  if (!isBuddyReferralIdShape(candidate)) return null;
  const value = candidate as string;
  const dot = value.indexOf(".");
  const packed = value.slice(0, dot);
  const tag = value.slice(dot + 1);
  const bytes = Buffer.from(packed, "base64url");
  if (bytes.length !== 16) return null;
  const hex = bytes.toString("hex");
  const bookingId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (!isUuid(bookingId)) return null;
  if (!tagMatches(tag, tagFor(bookingId))) return null;
  return bookingId;
}
