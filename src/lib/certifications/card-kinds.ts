export const CARD_KINDS = ["level", "specialty", "nitrox"] as const;
export type CardKind = (typeof CARD_KINDS)[number];
