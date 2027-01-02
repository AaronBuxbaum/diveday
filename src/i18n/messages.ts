import { createTranslator } from "next-intl";
import enUSContent from "./locales/en-US/content";
import enUSChrome from "./locales/en-US/diver.json";
import enUSWords from "./locales/en-US/words.json";
import esESContent from "./locales/es-ES/content";
import esESChrome from "./locales/es-ES/diver.json";
import esESWords from "./locales/es-ES/words.json";
import { messageFallback } from "./message-fallback";
import { translatorOnError } from "./on-error";
import { type MessageSection, type MessageSectionsIn, pickMessages } from "./pick-messages";
import type { WithRawText } from "./raw-text";
import { DEFAULT_DIVER_LOCALE, type DiverLocale, toDiverLocale } from "./settings";

/**
 * The diver-facing message bundles and the server-side translator built from
 * them (docs ADR 20260729-diver-copy-localization).
 *
 * Bundles are imported statically rather than loaded through next-intl's
 * request config, because the locale here comes from a database row read inside
 * the page — there is no request-scoped locale for `getRequestConfig` to
 * resolve. If the set ever grows past a handful of locales, switch to dynamic
 * `import()` per locale.
 *
 * Each locale's bundle is two halves composed into one:
 * `diver.json` is the diver's chrome (trip, booking, ready, recap, waiver…),
 * and `content/` is DiveDay's own content (the marketing site and the
 * switching guides), one section per file. Composing them here keeps every key
 * path, the `DiverMessages` type and every caller exactly as they were.
 */

const EN_US_MESSAGES = { ...enUSChrome, ...enUSContent, words: enUSWords };

export type DiverMessages = typeof EN_US_MESSAGES;

export const DIVER_MESSAGES: Readonly<Record<DiverLocale, DiverMessages>> = {
  "en-US": EN_US_MESSAGES,
  "es-ES": { ...esESChrome, ...esESContent, words: esESWords },
};

/** The bundle for a shop's locale, falling back to the default for anything unknown. */
export function messagesFor(locale: string | null | undefined): DiverMessages {
  return DIVER_MESSAGES[toDiverLocale(locale)];
}

/** A top-level section of the diver bundle (`"booking"`, `"rental"`, …). */
export type DiverMessageNamespace = keyof DiverMessages;

/**
 * **The namespaces no page ships whole**: the marketing site, the notification bodies, and the
 * switching guides. `DiverIntlProvider` refuses each by type; a client component names the section
 * it reads (`marketing.home.walk`).
 */
export const SERVER_ONLY_DIVER_NAMESPACES = [
  "marketing",
  "notifications",
  "switching",
] as const satisfies readonly DiverMessageNamespace[];

/** What `DiverIntlProvider` may hand to the client: a namespace (`booking`) or a section of one (`waiver.doctor`). */
export type ClientDiverMessageNamespace = Exclude<
  MessageSectionsIn<DiverMessages>,
  (typeof SERVER_ONLY_DIVER_NAMESPACES)[number]
>;

/**
 * The bundle for a shop's locale, narrowed to the named namespaces and sections. All of it is
 * serialized into the page, so name the smallest that covers the subtree.
 */
export function messagesForNamespaces(
  locale: string | null | undefined,
  namespaces: readonly MessageSectionsIn<DiverMessages>[],
): MessageSection {
  return pickMessages(messagesFor(locale), "diver bundle", namespaces);
}

function buildDiverTranslator(resolved: DiverLocale) {
  return createTranslator({
    locale: resolved,
    // Typed through `messagesFor` so key inference sees one bundle shape
    // rather than a union of every locale's (they are structurally identical
    // — `pnpm check:repo locale` is what keeps them that way).
    messages: messagesFor(resolved),
    onError: translatorOnError,
    getMessageFallback: ({ key }) => messageFallback(DIVER_MESSAGES[DEFAULT_DIVER_LOCALE], key),
  });
}

/**
 * A translator for one shop's locale, for use in Server Components and server
 * actions. Missing keys fall back to `DEFAULT_DIVER_LOCALE` before they fall
 * back to the key itself, so an untranslated string reads as English rather
 * than as `booking.heading` on a diver's screen.
 */
export function diverTranslator(locale: string | null | undefined): DiverTranslator {
  return buildDiverTranslator(toDiverLocale(locale));
}

/** The translator shape a component can accept as a prop. */
export type DiverTranslator = WithRawText<ReturnType<typeof buildDiverTranslator>>;

/**
 * A key the diver bundle actually holds. Naming it keeps the notice/label maps
 * that map a query param to its copy readable, and keeps them checked: a typo'd
 * key is a type error at the map rather than a fallback string at render.
 */
export type DiverMessageKey = Parameters<DiverTranslator>[0];

export type DiverMessageKeyUnder<
  Prefix extends string,
  Key = DiverMessageKey,
> = Key extends `${Prefix}.${infer Rest}` ? Rest : never;
