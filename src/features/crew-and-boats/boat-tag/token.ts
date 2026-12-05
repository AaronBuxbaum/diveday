import { decodeCapabilityId, encodeCapabilityId } from "@/lib/bookings/booking-link-token";
import { deriveLabelKey, signPayload, tagMatches } from "@/lib/platform/signed-token";

/**
 * **A boat's tag: one stable link per hull** (glossary, "Boat tag").
 *
 * `<id>.<tag>`: the boat's uuid as 22 base64url characters, then the first 22
 * characters (132 bits) of an HMAC over it, under a key derived from the auth
 * secret. Computed, never stored, so a printed sticker keeps working for as
 * long as the boat and the secret do, and there is nothing to issue or revoke.
 *
 * The link grants nothing on its own. The page it opens asks for a staff
 * session in the boat's own shop before it names a departure, so the tag only
 * spares a captain finding the trip; the signature keeps a guessed boat id
 * from probing which boats exist.
 */

const TAG_LENGTH = 22;
const LABEL = "diveday-boat-tag-v1";

function tagFor(idSegment: string, secret: string): string {
  return signPayload(deriveLabelKey(secret, LABEL), `boat-tag\0${idSegment}`).slice(0, TAG_LENGTH);
}

/** The token a boat's sticker carries. Throws with no secret configured. */
export function boatTagToken(boatId: string, secret: string | undefined): string {
  if (!secret) throw new Error("AUTH_SECRET is required to sign a boat tag.");
  const idSegment = encodeCapabilityId(boatId);
  return `${idSegment}.${tagFor(idSegment, secret)}`;
}

/** The boat a tag names, or null for anything that is not one of ours. Never throws. */
export function boatIdFromTag(token: string, secret: string | undefined): string | null {
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [idSegment, tag] = parts;
  if (!idSegment || !tag) return null;
  const boatId = decodeCapabilityId(idSegment);
  if (!boatId) return null;
  return tagMatches(tag, () => tagFor(idSegment, secret)) ? boatId : null;
}

/** Where a boat's tag opens. */
export function boatTagPath(token: string): string {
  return `/b/${token}`;
}

const TAG_PATH = /^\/b\/[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/;

/** A sign-in may return to a boat's tag: the tag itself still checks who signed in. */
export function isBoatTagReturn(value: string | null | undefined): boolean {
  return typeof value === "string" && TAG_PATH.test(value);
}
