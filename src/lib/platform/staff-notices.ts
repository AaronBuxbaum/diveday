import type { NoticeTone } from "@/components/ui/tone";
/**
 * The `?notice=` banner plumbing: a page redirects to itself with a code and looks it up in its
 * own map (ADR 20260730-staff-copy-localization). Bearer-token diver pages read through it too.
 */

export type NoticeMessage = { tone: NoticeTone; text: string };

/**
 * The codes a staff refusal may carry. With no `landing` it stands on Today, whose `AUTH_NOTICES`
 * covers exactly these; a `landing` words its own code (`auth-notices.test.ts`).
 */
export const TODAY_REFUSAL_NOTICES = [
  "waivers-not-authorized",
  "export-not-authorized",
  "reports-not-authorized",
  "settings-not-authorized",
  "team-not-authorized",
  "import-not-authorized",
  "backup-not-authorized",
  "whatsapp-not-authorized",
  "promos-not-authorized",
  "integrations-not-authorized",
  "billing-not-authorized",
  "day-blowout-not-authorized",
  "activity-not-authorized",
] as const;
export type TodayRefusalNotice = (typeof TODAY_REFUSAL_NOTICES)[number];

export const LANDED_REFUSAL_NOTICES = [
  "not-authorized",
  "dispute-not-authorized",
  "refund-not-authorized",
  "not-authorized-merge",
  "void-failed",
  "not-authorized-refund",
  "not-authorized-delete",
  "not-authorized-erase",
  "not-authorized-guardian-email",
  "not-authorized-fit",
  "pulse-not-authorized",
  "bill-not-authorized",
  "earlier-not-owner",
  "void-not-authorized",
  "local-order-invalid",
  "drill-invalid",
  "drysuit-experience-not-authorized",
] as const;
export type LandedRefusalNotice = (typeof LANDED_REFUSAL_NOTICES)[number];

/** A page's notice map, built in the request from its translator so the text tracks the locale. */
export type NoticeMessages<Code extends string = string> = Record<Code, NoticeMessage>;

/**
 * A domain code in kebab case. Normalises rather than refuses: it runs on a failure path, and an
 * unmatched code is already handled by every page.
 */
export function noticeCode(notice: string): string {
  return notice.toLowerCase().replaceAll("_", "-");
}

type Kebab<Code extends string> = Code extends `${infer Head}_${infer Rest}`
  ? `${Head}-${Kebab<Rest>}`
  : Code;

export type KebabCode<Code extends string> = Lowercase<Kebab<Code>>;

export type NoticeArg<Code extends string> = Code &
  (string extends Code ? unknown : KebabCode<Code>);

/**
 * `noticeCode` at the type level, so a page's `Record<NoticeCodeOf<Reason>, …>` misses no reason.
 * A widened `string` reason answers a sentinel key rather than `never`, because `Record<never, …>`
 * accepts any map and the exhaustiveness check would silently vanish.
 */
export type WidenedNoticeReason =
  "NoticeCodeOf was given a widened reason union, so this map no longer proves anything";

export type NoticeCodeOf<Reason extends string> = string extends Reason
  ? WidenedNoticeReason
  : Kebab<Lowercase<Reason>>;

/**
 * A path under a shop's staff namespace, every segment escaped: `shopSlug` is client-supplied, so
 * raw it could traverse (`../`) or detach the `?notice=` with `?` or `#` (`staff-notices.test.ts`).
 */
export function shopPath(slug: string, ...segments: (string | number)[]): string {
  return `/shop/${[slug, ...segments].map((segment) => encodeURIComponent(String(segment))).join("/")}`;
}

/**
 * A client `?returnTo=` reduced to a path inside this shop, or null: refuses another origin,
 * another shop, and traversal, by re-checking the normalised pathname.
 */
export function safeShopReturnPath(slug: string, value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const prefix = `${shopPath(slug)}/`;
  if (!trimmed.startsWith(prefix)) return null;
  try {
    const base = "https://diveday.invalid";
    const parsed = new URL(trimmed, base);
    if (parsed.origin !== base || !parsed.pathname.startsWith(prefix)) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * The URL a surface redirects to with a notice: every value percent-encoded, the code kebab, extra
 * params merged into any existing query ahead of a `#fragment`; an `undefined` extra drops out.
 */
export function noticeUrl<Code extends string>(
  path: string,
  notice: NoticeArg<Code>,
  extra?: Record<string, string | number | undefined>,
): string {
  const hashAt = path.indexOf("#");
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  const query = [
    `notice=${encodeURIComponent(noticeCode(notice))}`,
    ...Object.entries(extra ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`),
  ].join("&");
  const separator = /[?&]$/.test(base) ? "" : base.includes("?") ? "&" : "?";
  return `${base}${separator}${query}${hash}`;
}

/** The `?count=` a notice names, 1 to 999, or null; the param is hand-editable. */
export function noticeCountParam(raw: string | undefined): number | null {
  if (raw === undefined || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * Looks a `?notice=` up among the map's own keys, so `?notice=constructor` resolves to nothing rather
 * than `Object.prototype.constructor`. Casing and `_` are ignored on both sides: `noticeUrl` writes
 * kebab, and a map keyed by the domain's own spelling still answers it.
 */
export function noticeFromParam<Definition>(
  notice: string | undefined,
  notices: Record<string, Definition>,
): Definition | undefined {
  if (notice === undefined) return undefined;
  const code = noticeCode(notice);
  const key = Object.hasOwn(notices, notice)
    ? notice
    : Object.keys(notices).find((candidate) => noticeCode(candidate) === code);
  return key === undefined ? undefined : notices[key];
}

/** A resolved `?notice=` and the form it belongs to; `"page"` for one about the page itself. */
export type FormNotice = { form: string; tone: NoticeTone; text: string };

/** This form's notice, or nothing when the page's notice belongs to another form. */
export function noticeForForm<T extends FormNotice>(
  notice: T | undefined,
  form: string,
): T | undefined {
  // Generic so a surface's widened shape survives routing.
  return notice?.form === form ? notice : undefined;
}
