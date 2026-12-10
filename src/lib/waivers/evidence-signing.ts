import { createHmac, timingSafeEqual } from "node:crypto";
import { type Environment, liveEnvironment } from "@/lib/platform/env";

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
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    const { active, keys } = value as Partial<KeyRing>;
    if (
      typeof active !== "string" ||
      !KEY_ID.test(active) ||
      !keys ||
      typeof keys !== "object" ||
      Array.isArray(keys) ||
      !Object.hasOwn(keys, active)
    )
      throw new Error();
    for (const [id, secret] of Object.entries(keys)) {
      if (!KEY_ID.test(id) || typeof secret !== "string" || secret.length < 32) throw new Error();
    }
    return { active, keys };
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

function digest(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function envelopePayload(id: string, value: string): string {
  return `evidence-seal:v1:${id}\0${value}`;
}

/** New seals use the active key; existing installations do not rotate merely by deploying code. */
export function signEvidence(value: string, env: Environment = liveEnvironment()): string {
  const ring = keyRing(env);
  return `hmac-sha256:${ring.active}:${digest(envelopePayload(ring.active, value), ring.keys[ring.active])}`;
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
    if (
      parts.length !== 3 ||
      parts[0] !== "hmac-sha256" ||
      !KEY_ID.test(parts[1]) ||
      !HEX_DIGEST.test(parts[2])
    )
      return false;
    const id = parts[1];
    if (!Object.hasOwn(ring.keys, id)) return false;
    const expected = digest(envelopePayload(id, value), ring.keys[id]);
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(parts[2], "hex"));
  } catch {
    return false;
  }
}
