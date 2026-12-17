import { diverTranslator } from "@/i18n/messages";

/** "Thanks for diving with us — your dive recap:" and the diver's own link. */
export function recapText(locale: string, input: { shopName: string; recapUrl: string }): string {
  return diverTranslator(locale)("notifications.sms.recap", input);
}
