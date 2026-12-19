import { beforeEach, vi } from "vitest";

import type * as Request from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";

const DEFAULT_LOCALE: DiverLocale = "en-US";

let locale: DiverLocale = DEFAULT_LOCALE;
let firstHand: DiverLocale | null = null;

export function setRequestLocale(next: DiverLocale): void {
  locale = next;
}

export function setRequestFirstHandLocale(next: DiverLocale | null): void {
  firstHand = next;
}

export const requestLocale = vi.fn<typeof Request.requestLocale>(async () => locale);
export const requestFirstHandLocale = vi.fn<typeof Request.requestFirstHandLocale>(
  async () => firstHand,
);
export const requestTranslator = vi.fn<typeof Request.requestTranslator>(async () => {
  const { diverTranslator } = await import("@/i18n/messages");
  return { locale, t: diverTranslator(locale) };
});

vi.mock("@/i18n/request", async (importOriginal) => ({
  ...(await importOriginal<typeof Request>()),
  requestLocale,
  requestFirstHandLocale,
  requestTranslator,
}));

beforeEach(() => {
  locale = DEFAULT_LOCALE;
  firstHand = null;
  requestLocale.mockReset().mockImplementation(async () => locale);
  requestFirstHandLocale.mockReset().mockImplementation(async () => firstHand);
  requestTranslator.mockReset().mockImplementation(async () => {
    const { diverTranslator } = await import("@/i18n/messages");
    return { locale, t: diverTranslator(locale) };
  });
});
