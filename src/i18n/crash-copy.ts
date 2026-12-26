import { matchLocale } from "./negotiate";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "./settings";

/**
 * The words of `src/app/global-error.tsx`, the page that replaces the root layout when it crashes.
 * Nothing renders above it to carry a bundle, and importing one would put the whole of `diver.json`
 * in every visitor's script, so its few strings live here in both languages.
 */
export const CRASH_COPY: Record<
  DiverLocale,
  { title: string; body: string; tryAgain: string; email: (address: string) => string }
> = {
  "en-US": {
    title: "Something went sideways",
    body: "That one’s on us, and it’s already been reported. Try again, or write in directly if it keeps happening. Reaching out is always welcome.",
    tryAgain: "Try again",
    email: (address) => `Email ${address}`,
  },
  "es-ES": {
    title: "Algo se torció",
    body: "Esto es cosa nuestra y ya nos ha llegado el aviso. Inténtalo de nuevo o escríbenos si sigue pasando. Siempre nos alegra saber de ti.",
    tryAgain: "Intentar de nuevo",
    email: (address) => `Escribe a ${address}`,
  },
};

/** The reader's language off their browser, matched the way every page matches it. */
export function crashLocale(languages: readonly string[]): DiverLocale {
  return matchLocale(languages.map((tag) => ({ tag, quality: 1 }))) ?? DEFAULT_DIVER_LOCALE;
}
