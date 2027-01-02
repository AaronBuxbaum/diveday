import { CAPABILITY_ROUTE_PREFIXES, redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { isOneOf } from "@/lib/platform/is-one-of";

export const SITE_VISIT_KINDS = ["view", "demo", "setup", "call", "email", "booking"] as const;
export type SiteVisitKind = (typeof SITE_VISIT_KINDS)[number];

export const SITE_AREAS = ["marketing", "diver", "staff", "link", "demo"] as const;
export type SiteArea = (typeof SITE_AREAS)[number];

export const SITE_DEVICES = ["phone", "computer"] as const;
export type SiteDevice = (typeof SITE_DEVICES)[number];

export const DIRECT_SOURCE = "direct";

const STAFF_ROOTS = ["shop", "platform", "offline-manifest", "sign-in", "forgot-password"] as const;
const SHOP_ROOTS = ["shop", "s"] as const;
const MAX_PAGE_LENGTH = 200;
const MAX_LABEL_LENGTH = 80;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}(?:-\d{2})?$/;
const HOST = /^[a-z0-9.-]+$/;

export type VisitedPage = { page: string; area: SiteArea; shopSlug: string | null };

function pathOf(rawPath: string): string[] {
  const url = new URL(redactCapabilityUrl(rawPath), "https://visit.invalid");
  return url.pathname.split("/").filter(Boolean);
}

function areaOf(root: string | undefined): SiteArea {
  if (isOneOf(STAFF_ROOTS, root)) return "staff";
  if (root === "s") return "diver";
  return isOneOf(CAPABILITY_ROUTE_PREFIXES, root) ? "link" : "marketing";
}

function segmentName(segment: string, index: number, inShop: boolean): string {
  if (inShop && index === 1) return "[shop]";
  if (UUID.test(segment)) return "[id]";
  return DATE.test(segment) ? "[date]" : segment;
}

/** The page a path names, with every shop, record and token in it replaced by what it is. */
export function visitedPage(rawPath: string): VisitedPage | null {
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return null;
  const segments = pathOf(rawPath);
  const root = segments[0];
  const inShop = isOneOf(SHOP_ROOTS, root);
  const page = `/${segments.map((segment, index) => segmentName(segment, index, inShop)).join("/")}`;
  return {
    page: page.slice(0, MAX_PAGE_LENGTH),
    area: areaOf(root),
    shopSlug: inShop ? (segments[1] ?? null) : null,
  };
}

function label(value: string | null | undefined): string | null {
  return value?.trim().toLowerCase().slice(0, MAX_LABEL_LENGTH) || null;
}

export type Arrival = {
  referrerHost?: string | null;
  utmSource?: string | null;
  utmCampaign?: string | null;
};

/** Where an arrival came from: the link's own tag, else the site that linked here, else direct. */
export function arrivalSource(
  arrival: Arrival,
  ownHost: string,
): { source: string | null; campaign: string | null } {
  const campaign = label(arrival.utmCampaign);
  const tagged = label(arrival.utmSource);
  if (tagged) return { source: tagged, campaign };
  const host = label(arrival.referrerHost)?.replace(/^www\./, "");
  if (!host || !HOST.test(host)) return { source: DIRECT_SOURCE, campaign };
  return { source: host === ownHost.toLowerCase().replace(/^www\./, "") ? null : host, campaign };
}

export function deviceOf(userAgent: string): SiteDevice {
  return /mobi|android|iphone|ipad/i.test(userAgent) ? "phone" : "computer";
}
