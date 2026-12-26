import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import { identityReasonMessage } from "@/lib/people/identity-match";
import { readinessBlockerText } from "./readiness-labels";
import type { StaffTranslator } from "./staff-messages";

/** {@link identityReasonMessage} in words, or `fallback` (the blocker sentence). */
export function identityReasonText(
  t: StaffTranslator,
  claim: { bookedAs: string | null },
  recordName: string,
  fallback: string,
): string {
  const message = identityReasonMessage(claim, recordName);
  return message ? t(message.key, message.values) : fallback;
}

/**
 * **A blocker's sentence for the crew**: the boat manifest, its printed sheet
 * and the copy a crew phone saves.
 *
 * Every blocker reads as everywhere else but the identity question. On a held
 * seat that one says the seat is unconfirmed and that the *desk* settles it,
 * never "confirm who this is", which on a sheet at the rail tells the crew to
 * settle identity themselves; and when withholding dropped any other blocker
 * (`moreHoldsBehindConfirmation`), that other holds may still apply, without
 * saying which. "Confirm who this is" stays on the roster, where the confirm
 * control is.
 */
export function crewBlockerText(
  t: StaffTranslator,
  diver: { moreHoldsBehindConfirmation?: boolean },
  blocker: ReadinessBlocker,
): string {
  if (blocker.code !== "identity_unconfirmed") return readinessBlockerText(t, blocker);
  return t("manifest.heldSeatNotConfirmed", {
    moreHolds: diver.moreHoldsBehindConfirmation ? "yes" : "no",
  });
}
