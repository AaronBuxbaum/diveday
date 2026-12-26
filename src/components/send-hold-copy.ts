import type { StaffTranslator } from "@/i18n/staff-messages";
import type { SendHoldCopy } from "./SendHold";

/**
 * Words for `SendHold`, resolved server-side and passed down as plain data —
 * the house pattern for a staff Client Component.
 */
export function sendHoldCopy(t: StaffTranslator): SendHoldCopy {
  return {
    sendingNow: t("words.busy.sending"),
    undo: t("shared.sendHold.undo"),
  };
}
