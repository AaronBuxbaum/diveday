import type { GearItemKind, GearServiceKind } from "@/lib/gear/gear";
import type { DiverTranslator } from "./messages";

/** One piece as a customer reads it: "regulator", or "regulator (Apeks XTX200)". */
export function customerGearPieceText(
  t: DiverTranslator,
  piece: { kind: GearItemKind; brandModel?: string | null },
): string {
  const word = t(`notifications.gearPieces.${piece.kind}`);
  const model = piece.brandModel?.trim();
  return model ? t("notifications.gearPieces.withModel", { piece: word, model }) : word;
}

export function customerGearDueText(
  t: DiverTranslator,
  input: { clock: GearServiceKind; piece: string; date: string },
): string {
  return t(`notifications.gearServiceDue.due.${input.clock}`, {
    piece: input.piece,
    date: input.date,
  });
}
