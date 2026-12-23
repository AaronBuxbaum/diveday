/**
 * The route tree is the registry; a page's parent is its URL's parent (`docs/design/principles.md`
 * §10). `staff-routes.test.ts` fails on a page with no node or a node with no page; a node writes
 * its parent only where the URL lies about it.
 */

import { keysOf } from "@/lib/platform/typed-record";

export type StaffRouteNode = {
  /** The parent below `[shopSlug]` when the URL's own is not it; `[name]` takes this page's params; `null` for none. */
  readonly parent?: string | null;
  /** A departure's face (ADR 20260827-the-departure): its way up is the departure's parent. */
  readonly face?: true;
  readonly upHash?: string;
};

const BOARD = "schedule/board";
const SETTINGS = "settings";

/** Every staff page, keys sorted as the file system lists them. */
export const STAFF_ROUTES = {
  "": {},
  boats: { parent: SETTINGS },
  courses: {},
  "courses/[slug]/edit": {},
  "courses/follow-up": {},
  "dive-sites": {},
  "dive-sites/new": {},
  "dive-sites/[id]": {},
  divers: {},
  "divers/[personId]": {},
  "divers/[personId]/computer-dives": {},
  "divers/[personId]/merge/[survivorId]": {},
  "divers/[personId]/waivers/[recordId]": { upHash: "#waiver" },
  "divers/[personId]/waivers/[recordId]/print": {},
  "divers/waivers": {},
  gear: {},
  "gear/[id]": {},
  "gear/rentals/[ticketId]": {},
  "gear/work-orders": {},
  "gear/work-orders/[workOrderId]": {},
  "gear/work-orders/[workOrderId]/tag": {},
  inbox: {},
  "lost-found": {},
  // `/me` has no page: the account hub is `me/security`.
  "me/calendar": { parent: "me/security" },
  "me/email": { parent: "me/security" },
  "me/security": {},
  orders: {},
  "orders/[id]": {},
  "orders/[id]/print/dispute": {},
  print: {},
  "print/boat-tags": { parent: "boats" },
  "print/counter-card": { parent: SETTINGS },
  promos: {},
  reports: {},
  requests: {},
  reviews: {},
  safety: {},
  "safety/drills": {},
  "safety/print": {},
  "safety-checklist": { parent: SETTINGS },
  "schedule/blowout/day/[date]": { parent: BOARD },
  "schedule/board": {},
  "schedule/boats": {},
  "schedule/day/[date]": { parent: BOARD },
  "schedule/month": { parent: BOARD },
  "schedule/series/[tripId]": { parent: "trips/[tripId]", upHash: "?view=edit" },
  settings: {},
  "settings/activity": {},
  "settings/billing": {},
  "settings/backups": {},
  "settings/bookkeeper": {},
  "settings/diver-messages": {},
  "settings/dock-board": {},
  "settings/dock-day": {},
  "settings/embed": {},
  "settings/emergency-reference": {},
  "settings/export": {},
  "settings/features": {},
  "settings/import": {},
  "settings/integrations": {},
  "settings/profile": {},
  "settings/rentals": {},
  "settings/team": {},
  "settings/trip-defaults": {},
  "settings/waivers": {},
  "settings/waivers/print": {},
  "settings/whatsapp": {},
  staffing: {},
  "staffing/print": {},
  "trip-tags": { parent: SETTINGS },
  "trips/[id]": { parent: BOARD },
  "trips/[id]/how-it-went": { upHash: "?phase=wrapped" },
  "trips/[id]/incidents/[reportId]": { upHash: "?phase=wrapped#incidents" },
  "trips/[id]/log": {},
  "trips/[id]/log/print": {},
  "trips/[id]/manifest": { face: true },
  "trips/[id]/party/[leadId]/waivers": {},
  "trips/[id]/party/[leadId]/waivers/[bookingId]/doctor": {},
  "trips/[id]/prep": { face: true },
} as const satisfies Record<string, StaffRouteNode>;

export type StaffRouteKey = keyof typeof STAFF_ROUTES;

export type StaffRouteMatch = {
  readonly key: StaffRouteKey;
  readonly shopSlug: string;
  readonly params: Readonly<Record<string, string>>;
  readonly parentHref: string | null;
};

const STAFF_PREFIX = "/shop/";

function segmentsOf(path: string): string[] {
  return path === "" ? [] : path.split("/");
}

function isParam(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]");
}

function bind(key: string, segments: readonly string[]): Record<string, string> | null {
  const pattern = segmentsOf(key);
  if (pattern.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const segment = segments[index] ?? "";
    if (isParam(part)) {
      if (segment === "") return null;
      params[part.slice(1, -1)] = segment;
    } else if (part !== segment) {
      return null;
    }
  }
  return params;
}

/**
 * A static segment outranks a param at the first place two keys differ, as the
 * router decides it: `gear/work-orders` is not `gear/[id]`.
 */
function moreSpecific(a: string, b: string): boolean {
  const left = segmentsOf(a);
  const right = segmentsOf(b);
  for (const [index, part] of left.entries()) {
    const other = right[index] ?? "";
    if (isParam(part) !== isParam(other)) return !isParam(part);
  }
  return false;
}

function matchKey(
  segments: readonly string[],
): { key: StaffRouteKey; params: Record<string, string> } | null {
  let best: { key: StaffRouteKey; params: Record<string, string> } | null = null;
  for (const key of keysOf(STAFF_ROUTES)) {
    const params = bind(key, segments);
    if (params && (best === null || moreSpecific(key, best.key))) best = { key, params };
  }
  return best;
}

function fill(template: string, params: Readonly<Record<string, string>>): string {
  return segmentsOf(template)
    .map((part) => (isParam(part) ? (params[part.slice(1, -1)] ?? part) : part))
    .join("/");
}

function parentPath(
  key: StaffRouteKey,
  segments: readonly string[],
  params: Readonly<Record<string, string>>,
): string | null {
  const node: StaffRouteNode = STAFF_ROUTES[key];
  if (node.face) {
    const departure = segments.slice(0, 2);
    const match = matchKey(departure);
    return match ? parentPath(match.key, departure, match.params) : null;
  }
  if (node.parent !== undefined) return node.parent === null ? null : fill(node.parent, params);
  // The nearest ancestor that is a page, read off the pattern, never matched afresh:
  // `gear/rentals` would match `gear/[id]`.
  const pattern = segmentsOf(key);
  for (let depth = pattern.length - 1; depth >= 1; depth -= 1) {
    if (Object.hasOwn(STAFF_ROUTES, pattern.slice(0, depth).join("/"))) {
      return segments.slice(0, depth).join("/");
    }
  }
  return null;
}

/** The staff page a pathname is, with its parent's href; null for a non-staff path. */
export function staffRouteAt(pathname: string): StaffRouteMatch | null {
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  if (!path.startsWith(STAFF_PREFIX)) return null;
  const [shopSlug = "", ...segments] = path
    .slice(STAFF_PREFIX.length)
    .split("/")
    .filter((segment) => segment !== "");
  if (shopSlug === "") return null;
  const match = matchKey(segments);
  if (!match) return null;
  const parent = parentPath(match.key, segments, match.params);
  const node: StaffRouteNode = STAFF_ROUTES[match.key];
  return {
    key: match.key,
    shopSlug,
    params: match.params,
    parentHref:
      parent === null
        ? null
        : `${STAFF_PREFIX}${shopSlug}${parent === "" ? "" : `/${parent}`}${node.upHash ?? ""}`,
  };
}

/** The diver pages with a way up, to `/s/<shopSlug>`; the rest are `PublicShopNav` destinations. */
const PUBLIC_PAGES_WITH_A_WAY_UP = ["reviews", "sites/[siteSlug]", "trips/[id]"] as const;

const PUBLIC_PREFIX = "/s/";

/** The href of the page above `pathname`, staff or diver; null when none. */
export function wayUpHref(pathname: string): string | null {
  const staff = staffRouteAt(pathname);
  if (staff) return staff.parentHref;
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  if (!path.startsWith(PUBLIC_PREFIX)) return null;
  const [shopSlug = "", ...segments] = path
    .slice(PUBLIC_PREFIX.length)
    .split("/")
    .filter((segment) => segment !== "");
  if (shopSlug === "") return null;
  return PUBLIC_PAGES_WITH_A_WAY_UP.some((key) => bind(key, segments) !== null)
    ? `${PUBLIC_PREFIX}${shopSlug}`
    : null;
}
