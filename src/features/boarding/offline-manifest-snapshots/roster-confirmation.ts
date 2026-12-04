import { authSecret } from "@/lib/accounts/auth-secret";
import { isRollCallCheckpoint } from "@/lib/boarding/roll-call";
import { deriveLabelKey, signPayload, tagMatches } from "@/lib/platform/signed-token";

const nonceShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Binding = {
  shopId: string;
  tripId: string;
  sessionId: string;
  nonce: string;
  renderId: string;
  erasureEpoch: number;
  checkpoint: string;
  readCompletedAt: number;
};

/** Binds a rendered roster's challenge to its server-side authenticated session. */
export function signRosterConfirmation(binding: Binding): string | null {
  if (
    !authSecret ||
    !binding.sessionId ||
    !isRollCallCheckpoint(binding.checkpoint, 5) ||
    !Number.isSafeInteger(binding.erasureEpoch) ||
    binding.erasureEpoch < 0 ||
    !Number.isSafeInteger(binding.readCompletedAt) ||
    binding.readCompletedAt <= 0 ||
    binding.readCompletedAt > 8_640_000_000_000_000 ||
    !nonceShape.test(binding.nonce) ||
    !nonceShape.test(binding.renderId)
  )
    return null;
  const key = deriveLabelKey(authSecret, "diveday-manifest-roster-confirmation-v1");
  return signPayload(
    key,
    JSON.stringify([
      binding.shopId,
      binding.tripId,
      binding.sessionId,
      binding.nonce,
      binding.renderId,
      binding.erasureEpoch,
      binding.checkpoint,
      binding.readCompletedAt,
    ]),
  );
}

/** Opaque, stable scope for historical labels; it grants no access. */
export function signRosterHistoryScope(
  binding: Pick<Binding, "shopId" | "tripId" | "sessionId" | "checkpoint">,
): string | null {
  if (
    !authSecret ||
    !binding.shopId ||
    !binding.tripId ||
    !binding.sessionId ||
    !isRollCallCheckpoint(binding.checkpoint, 5)
  )
    return null;
  const key = deriveLabelKey(authSecret, "diveday-manifest-roster-history-scope-v1");
  return signPayload(
    key,
    JSON.stringify([binding.shopId, binding.tripId, binding.sessionId, binding.checkpoint]),
  );
}

/** The supplied proof is never an authorization credential; the caller must check the live session. */
export function verifyRosterConfirmation(binding: Binding, proof: string): boolean {
  if (proof.length > 256) return false;
  return tagMatches(proof, () => signRosterConfirmation(binding) ?? "");
}
