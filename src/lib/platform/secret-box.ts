import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { type Environment, liveEnvironment } from "@/lib/platform/env";

/**
 * AES-256-GCM sealing for third-party credentials DiveDay stores on a shop's behalf (ADR
 * 20260802-whatsapp-cloud-api-per-shop): a tampered value fails to open. Callers treat "cannot
 * open" as "no working credential", so a bad key degrades a channel instead of a cron.
 */

const SCHEME = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const SECRET_KEY_VARIABLE = "SECRET_ENCRYPTION_KEY";
const PREVIOUS_SECRET_KEY_VARIABLE = "SECRET_ENCRYPTION_KEY_PREVIOUS";

/**
 * The key that seals, and the one it replaced, which only opens: two-factor secrets are bound to
 * this key, so a one-step swap would lock out every staffer using it.
 */
export interface SecretKeyring {
  readonly current: Buffer;
  readonly previous: Buffer | null;
}

export type SecretKey = Buffer | SecretKeyring;

export type SecretKeyResult =
  | { status: "ok"; key: SecretKeyring }
  | { status: "unset" }
  | {
      status: "invalid";
      variable: typeof SECRET_KEY_VARIABLE | typeof PREVIOUS_SECRET_KEY_VARIABLE;
      reason: "not_base64" | "wrong_length";
    };

/**
 * The keyring from `SECRET_ENCRYPTION_KEY` (and `_PREVIOUS` during a rotation), 32 base64 bytes
 * each. Absent is legitimate; present but malformed is refused loudly.
 */
export function secretKeyFromEnvironment(env: Environment = liveEnvironment()): SecretKeyResult {
  const current = parseKey(env.SECRET_ENCRYPTION_KEY);
  if (current.status === "unset") return { status: "unset" };
  if (current.status === "invalid") {
    return {
      status: "invalid",
      variable: SECRET_KEY_VARIABLE,
      reason: current.reason,
    };
  }
  const previous = parseKey(env.SECRET_ENCRYPTION_KEY_PREVIOUS);
  if (previous.status === "invalid") {
    return {
      status: "invalid",
      variable: PREVIOUS_SECRET_KEY_VARIABLE,
      reason: previous.reason,
    };
  }
  return {
    status: "ok",
    key: {
      current: current.key,
      previous: previous.status === "ok" && !previous.key.equals(current.key) ? previous.key : null,
    },
  };
}

export type SecretKeyRefusal = "encryption_key_unset" | "encryption_key_invalid";

export type SecretKeyResolution = SecretKey | SecretKeyRefusal;

export function resolveSecretKey(key: SecretKey | null | undefined): SecretKeyResolution {
  if (key !== undefined) return key ?? "encryption_key_unset";
  const result = secretKeyFromEnvironment();
  if (result.status === "ok") return result.key;
  return result.status === "unset" ? "encryption_key_unset" : "encryption_key_invalid";
}

type ParsedKey =
  | { status: "ok"; key: Buffer }
  | { status: "unset" }
  | { status: "invalid"; reason: "not_base64" | "wrong_length" };

function parseKey(value: string | undefined): ParsedKey {
  const raw = value?.trim();
  if (!raw) return { status: "unset" };
  let decoded: Buffer;
  try {
    decoded = Buffer.from(raw, "base64");
  } catch {
    return { status: "invalid", reason: "not_base64" };
  }
  // `Buffer.from(_, "base64")` never throws, so the length check catches a mis-pasted value.
  if (decoded.length !== KEY_BYTES) {
    return {
      status: "invalid",
      reason: decoded.length === 0 ? "not_base64" : "wrong_length",
    };
  }
  return { status: "ok", key: decoded };
}

export function openingKeys(key: SecretKey): Buffer[] {
  if (Buffer.isBuffer(key)) return [key];
  return key.previous ? [key.current, key.previous] : [key.current];
}

/**
 * The first 16 hex digits of a key's SHA-256, stored beside what it protects. Shell:
 * `printf %s "$KEY" | base64 -d | sha256sum | cut -c1-16`.
 */
export function secretKeyFingerprint(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** One account's two-factor secret to trial-open and the fingerprint behind its recovery codes. */
export interface StoredSealing {
  readonly sealed: string | null;
  readonly codesKeyId: string | null;
}

export type KeyringCheck =
  | { status: "ok"; checked: number }
  | {
      status: "cannot_open";
      /** `previous_missing`: rotated without moving the old key across. `keys_do_not_open`: the previous key is wrong. */
      reason: "previous_missing" | "keys_do_not_open";
      checked: number;
      lockedOut: number;
    };

/**
 * Whether this keyring opens what is already stored, so the deploy refuses a well-formed wrong key
 * that would lock out two-factor sign-in. Counts only: the result is printed into a build log.
 */
export function keyringOpensStored(
  key: SecretKeyring,
  stored: readonly StoredSealing[],
): KeyringCheck {
  const known = new Set(openingKeys(key).map(secretKeyFingerprint));
  let lockedOut = 0;
  for (const account of stored) {
    const secretOpens = account.sealed === null || openSecret(account.sealed, key) !== null;
    const codesMatch = account.codesKeyId === null || known.has(account.codesKeyId);
    if (!secretOpens || !codesMatch) lockedOut += 1;
  }
  if (lockedOut === 0) return { status: "ok", checked: stored.length };
  return {
    status: "cannot_open",
    reason: key.previous ? "keys_do_not_open" : "previous_missing",
    checked: stored.length,
    lockedOut,
  };
}

/** The other sealed kinds the deploy samples; a wrong key breaks them silently. */
const SEALED_SECRET_KINDS = ["whatsapp", "connector", "backup"] as const;
export type SealedSecretKind = (typeof SEALED_SECRET_KINDS)[number];

export interface SealedSecretSample {
  readonly kind: SealedSecretKind;
  readonly sealed: string;
}

/** Counts and kind names only: printed into a build log. */
export type SampleCheck =
  | { status: "ok"; checked: number }
  | {
      status: "cannot_open";
      reason: "previous_missing" | "keys_do_not_open";
      checked: number;
      unopened: SealedSecretKind[];
    };

/** Whether this keyring opens one stored value of each other kind; a kind with no rows is skipped. */
export function keyringOpensSamples(
  key: SecretKeyring,
  samples: readonly SealedSecretSample[],
): SampleCheck {
  const unopened = SEALED_SECRET_KINDS.filter((kind) =>
    samples.some((sample) => sample.kind === kind && openSecret(sample.sealed, key) === null),
  );
  if (unopened.length === 0) return { status: "ok", checked: samples.length };
  return {
    status: "cannot_open",
    reason: key.previous ? "keys_do_not_open" : "previous_missing",
    checked: samples.length,
    unopened,
  };
}

export function sealingKey(key: SecretKey): Buffer {
  return Buffer.isBuffer(key) ? key : key.current;
}

/** Seals under the current key with a fresh IV, as `v1.<iv>.<tag>.<ciphertext>` in base64url. */
export function sealSecret(plaintext: string, key: SecretKey): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(key), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [SCHEME, base64url(iv), base64url(tag), base64url(ciphertext)].join(".");
}

/** The plaintext, or null for any failure: telling them apart would mostly serve an attacker. */
export function openSecret(sealed: string, key: SecretKey): string | null {
  return openSecretWithKeyring(sealed, key)?.plaintext ?? null;
}

/** `openSecret`, also saying whether the previous key opened it, so the caller can re-seal. */
export function openSecretWithKeyring(
  sealed: string,
  key: SecretKey,
): { plaintext: string; sealedWithPrevious: boolean } | null {
  const keys = openingKeys(key);
  for (const [index, candidate] of keys.entries()) {
    const plaintext = openWith(sealed, candidate);
    if (plaintext !== null) return { plaintext, sealedWithPrevious: index > 0 };
  }
  return null;
}

function openWith(sealed: string, key: Buffer): string | null {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== SCHEME) return null;
  const [, ivPart, tagPart, ciphertextPart] = parts;
  try {
    const iv = fromBase64url(ivPart);
    const tag = fromBase64url(tagPart);
    const ciphertext = fromBase64url(ciphertextPart);
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    // `final()` verifies the GCM tag and throws on tampering.
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function base64url(value: Buffer): string {
  return value.toString("base64url");
}

function fromBase64url(value: string | undefined): Buffer {
  return Buffer.from(value ?? "", "base64url");
}
