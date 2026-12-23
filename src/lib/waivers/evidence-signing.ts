import { createHmac, timingSafeEqual } from "node:crypto";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { mustExist } from "@/lib/platform/must-exist";
import { recordFrom } from "@/lib/platform/typed-record";
import { isRecord } from "@/lib/platform/unknown-value";

/** Field-set versions live with the records; this envelope identifies only the signing key. */
const KEY_ID = /^[A-Za-z0-9_-]{1,48}$/;
const HEX_DIGEST = /^[a-f0-9]{64}$/;
type KeyRing = { active: string; keys: Record<string, string> };

/**
 * The key that seals when no registry is configured. A registry adopted later
 * keeps it under this id, or every seal it made stops verifying.
 */
const DEFAULT_KEY_ID = "default";

function keyRing(env: Environment): KeyRing {
  const raw = env.WAIVER_INTEGRITY_KEYS;
  if (raw === undefined || raw === "")
    return { active: DEFAULT_KEY_ID, keys: { [DEFAULT_KEY_ID]: unconfiguredSecret(env) } };
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || Array.isArray(value)) throw new Error("not_an_object");
    const { active, keys } = value;
    if (
      typeof active !== "string" ||
      !KEY_ID.test(active) ||
      !isRecord(keys) ||
      Array.isArray(keys) ||
      !Object.hasOwn(keys, active)
    )
      throw new Error("bad_shape");
    const secrets = recordFrom(Object.keys(keys), (id) => {
      const secret = keys[id];
      if (!KEY_ID.test(id) || typeof secret !== "string" || secret.length < 32)
        throw new Error("bad_key");
      return secret;
    });
    return { active, keys: secrets };
  } catch {
    // Configuration can contain secrets: never include the input or parser exception.
    throw new Error("evidence_key_config_invalid");
  }
}

function unconfiguredSecret(env: Environment): string {
  return (
    env.WAIVER_INTEGRITY_SECRET || env.AUTH_SECRET || "diveday-development-waiver-integrity-secret"
  );
}

function secretNamed(ring: KeyRing, id: string): string | undefined {
  return Object.hasOwn(ring.keys, id) ? ring.keys[id] : undefined;
}

function digest(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function envelopePayload(id: string, value: string): string {
  return `evidence-seal:v1:${id}\0${value}`;
}

/** New seals use the active key; existing installations do not rotate merely by deploying code. */
export function signEvidence(value: string, env: Environment = liveEnvironment()): string {
  const ring = keyRing(env);
  const secret = mustExist(secretNamed(ring, ring.active), "the active evidence key");
  return `hmac-sha256:${ring.active}:${digest(envelopePayload(ring.active, value), secret)}`;
}

/** Select one named key, never re-seal a record or try every key until one matches. */
export function verifyEvidence(
  value: string,
  seal: string,
  env: Environment = liveEnvironment(),
): boolean {
  try {
    const ring = keyRing(env);
    const parts = seal.split(":");
    const [scheme, id, sealedDigest] = parts;
    if (
      parts.length !== 3 ||
      scheme !== "hmac-sha256" ||
      id === undefined ||
      sealedDigest === undefined ||
      !KEY_ID.test(id) ||
      !HEX_DIGEST.test(sealedDigest)
    )
      return false;
    const secret = secretNamed(ring, id);
    if (secret === undefined) return false;
    const expected = digest(envelopePayload(id, value), secret);
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sealedDigest, "hex"));
  } catch {
    return false;
  }
}
