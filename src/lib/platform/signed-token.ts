import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/** The shared steps of every signed capability: a purpose-separated key, an HMAC, a non-throwing compare. */

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** HKDF-SHA256 of the auth secret under a fixed per-purpose label: 32 bytes, empty salt. */
export function deriveLabelKey(authSecret: string, label: string): Buffer {
  return Buffer.from(hkdfSync("sha256", authSecret, "", label, 32));
}

/** HMAC-SHA256, unpadded base64url; a string key and a Buffer key are different keys. */
export function signPayload(key: Buffer | string, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

/**
 * Whether `supplied` is exactly `expected`, false for anything not shaped like a tag:
 * `timingSafeEqual` throws on unequal byte lengths, which multibyte characters can hide. A function
 * `expected` is called only after the shape check.
 */
export function tagMatches(supplied: unknown, expected: string | (() => string)): boolean {
  if (typeof supplied !== "string" || supplied.length === 0) return false;
  if (!BASE64URL.test(supplied)) return false;
  const suppliedBytes = Buffer.from(supplied, "utf8");
  const expectedBytes = Buffer.from(typeof expected === "function" ? expected() : expected, "utf8");
  if (suppliedBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(suppliedBytes, expectedBytes);
}
