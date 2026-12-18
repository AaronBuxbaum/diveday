import type { DeskPayment } from "@/lib/money/desk-payment";
import type { DiverTranslator } from "./messages";

/** The sentence, or null when the shop has not said. */
export function deskPaymentSentence(
  t: DiverTranslator,
  deskPayment: DeskPayment | null | undefined,
): string | null {
  return deskPayment ? t(`booking.money.deskPayment.${deskPayment}`) : null;
}
