import type { StaffMessageKey } from "@/i18n/staff-messages";
import { destinationSwitches } from "@/lib/shop-setup/feature-coverage";
import { ALL_SWITCHES_ON, type ShopSwitchesOn } from "@/lib/shop-setup/shop-features";

/**
 * Every place a staff member can go inside `/shop/<shopSlug>`, in one list the nav and the
 * palette both derive from. Paths, gates and grouping only; each consumer resolves labels by `id`
 * (ADR 20260731-domain-layer-copy-leaks).
 */

/** A gated destination is absent, never disabled (ADR 20260724-role-gated-surfaces-hide-not-explain). */
type StaffDestinationGate =
  | "waivers"
  | "reports"
  | "team"
  | "settings"
  | "boats"
  | "tripTags"
  | "safetyChecklist";

export type StaffDestinationGates = Record<StaffDestinationGate, boolean>;

/** A badge count is computed by whoever renders the nav, never queried here. */
export type StaffDestinationBadge = "blockers";

/** Blocked is always danger (`readinessStatusTone`), the nav badge included. */
export const STAFF_DESTINATION_BADGE_TONES: Record<StaffDestinationBadge, "primary" | "danger"> = {
  blockers: "danger",
};

/** The sections of the shop (ADR 20261001-logbook, after 20260919-one-idea): every destination belongs to exactly one. */
export type StaffSection =
  | "today"
  | "schedule"
  | "divers"
  | "inbox"
  | "money"
  | "safety"
  | "diveSites"
  | "courses"
  | "gear"
  | "settings";

/** The sections in nav order, each led by the destination its row opens. */
const STAFF_NAV_SECTIONS = [
  { section: "today", id: "today" },
  { section: "schedule", id: "board" },
  { section: "divers", id: "divers" },
  { section: "inbox", id: "inbox" },
  { section: "money", id: "orders" },
  { section: "safety", id: "safety" },
  { section: "courses", id: "courses" },
  { section: "diveSites", id: "diveSites" },
  { section: "gear", id: "gear" },
  { section: "settings", id: "settings" },
] as const satisfies readonly { section: StaffSection; id: StaffDestinationId }[];

/** The phone's tab bar: four sections and a More sheet holding the rest. */
export const STAFF_PHONE_TABS = [
  "today",
  "schedule",
  "divers",
  "inbox",
] as const satisfies readonly StaffSection[];

/**
 * Whether Courses and Gear are nav rows, and which Features switches are on: a destination tied
 * to a switch that is off is gone everywhere, because its page redirects.
 */
export type StaffNavOffers = {
  gearFleet: boolean;
  switches: ShopSwitchesOn;
};

function sectionOffered(section: StaffSection, offers: StaffNavOffers): boolean {
  if (section === "courses") return offers.switches.courses;
  if (section === "gear") return offers.switches.workOrders || offers.gearFleet;
  return true;
}

export type StaffDestinationId =
  | "today"
  | "divers"
  | "board"
  | "addBooking"
  | "staffing"
  | "lostFound"
  | "diveSites"
  | "boats"
  | "tripTags"
  | "safetyChecklist"
  | "gear"
  | "workOrders"
  | "newWorkOrder"
  | "rentOut"
  | "courses"
  | "courseFollowUp"
  | "reviews"
  | "requests"
  | "inbox"
  | "orders"
  | "waivers"
  | "signedWaivers"
  | "reports"
  | "safety"
  | "drills"
  | "promoCodes"
  | "settings"
  | "team"
  | "calendarFeed"
  | "emailSettings"
  | "security"
  | "activity";

export type StaffDestinationLabels = Record<StaffDestinationId, string>;

/** A page's own name where it differs from its label; most pages agree with their tab. */
export type StaffDestinationTitles = Partial<Record<StaffDestinationId, string>>;

/**
 * Where each destination's word lives in the staff bundle, so a page's eyebrow reads the key its
 * nav tab reads. The `<h1>` is not here (ADR 20261001-logbook).
 */
export const STAFF_DESTINATION_LABEL_KEYS: Record<StaffDestinationId, StaffMessageKey> = {
  today: "shared.shopNavLinks.today",
  divers: "shared.shopNavLinks.divers",
  board: "shared.shopNavLinks.board",
  addBooking: "shared.shopNavLinks.addBooking",
  staffing: "shared.shopNavLinks.staffing",
  lostFound: "shared.shopNavLinks.lostFound",
  diveSites: "shared.shopNavLinks.diveSites",
  boats: "shared.shopNavLinks.boats",
  tripTags: "shared.shopNavLinks.tripTags",
  safetyChecklist: "shared.shopNavLinks.safetyChecklist",
  gear: "shared.shopNavLinks.gear",
  workOrders: "shared.shopNavLinks.workOrders",
  newWorkOrder: "shared.shopNavLinks.newWorkOrder",
  rentOut: "shared.shopNavLinks.rentOut",
  courses: "shared.shopNavLinks.courses",
  courseFollowUp: "shared.shopNavLinks.courseFollowUp",
  reviews: "shared.shopNavLinks.reviews",
  requests: "shared.shopNavLinks.requests",
  inbox: "shared.shopNavLinks.inbox",
  orders: "shared.shopNavLinks.orders",
  waivers: "shared.shopNavLinks.waivers",
  signedWaivers: "shared.shopNavLinks.signedWaivers",
  reports: "shared.shopNavLinks.reports",
  safety: "shared.shopNavLinks.safety",
  drills: "shared.shopNavLinks.drills",
  promoCodes: "shared.shopNavLinks.promoCodes",
  settings: "shared.shopNavLinks.settings",
  team: "shared.shopNavLinks.team",
  calendarFeed: "shared.shopNavLinks.calendarFeed",
  emailSettings: "shared.shopNavLinks.emailSettings",
  security: "shared.shopNavLinks.security",
  activity: "shared.shopNavLinks.activity",
};

/**
 * A destination's stable headline where it differs from its label, so the palette finds a page by
 * the name it calls itself.
 */
export const STAFF_DESTINATION_TITLE_KEYS: Partial<Record<StaffDestinationId, StaffMessageKey>> = {
  inbox: "shared.shopSections.inbox",
  orders: "shared.shopSections.money",
};

export type StaffDestination = {
  readonly id: StaffDestinationId;
  readonly suffix: string;
  /** An act's panel query (`add=1`); a place is its path. */
  readonly query?: string;
  readonly section: StaffSection;
  readonly gate?: StaffDestinationGate;
  readonly badge?: StaffDestinationBadge;
  /** Prefixes outside its subtree that also light it, for pages with no destination of their own. */
  readonly alsoMatch?: readonly string[];
};

/** Palette order; within a section, the first visible destination opens a row whose lead is gated away. */
export const STAFF_DESTINATIONS: readonly StaffDestination[] = [
  { id: "today", suffix: "", section: "today", badge: "blockers" },
  { id: "divers", suffix: "/divers", section: "divers" },
  { id: "signedWaivers", suffix: "/divers/waivers", section: "divers", gate: "waivers" },
  {
    id: "board",
    suffix: "/schedule/board",
    section: "schedule",
    alsoMatch: ["/trips", "/schedule/day"],
  },
  { id: "addBooking", suffix: "?call=1", section: "schedule" },
  { id: "staffing", suffix: "/staffing", section: "schedule" },
  { id: "lostFound", suffix: "/lost-found", section: "schedule" },
  { id: "inbox", suffix: "/inbox", section: "inbox" },
  { id: "requests", suffix: "/requests", section: "inbox" },
  { id: "reviews", suffix: "/reviews", section: "inbox" },
  { id: "orders", suffix: "/orders", section: "money" },
  { id: "reports", suffix: "/reports", section: "money", gate: "reports" },
  { id: "promoCodes", suffix: "/promos", section: "money", gate: "reports" },
  { id: "safety", suffix: "/safety", section: "safety", gate: "reports" },
  { id: "drills", suffix: "/safety/drills", section: "safety", gate: "reports" },
  { id: "courses", suffix: "/courses", section: "courses" },
  { id: "courseFollowUp", suffix: "/courses/follow-up", section: "courses" },
  { id: "gear", suffix: "/gear", section: "gear" },
  { id: "workOrders", suffix: "/gear/work-orders", section: "gear" },
  { id: "newWorkOrder", suffix: "/gear/work-orders", query: "add=1", section: "gear" },
  { id: "rentOut", suffix: "/gear", query: "add=rental", section: "gear" },
  { id: "diveSites", suffix: "/dive-sites", section: "diveSites" },
  // The boats gate is also false for a shop that does not dive from a boat.
  { id: "boats", suffix: "/boats", section: "settings", gate: "boats" },
  { id: "tripTags", suffix: "/trip-tags", section: "settings", gate: "tripTags" },
  {
    id: "safetyChecklist",
    suffix: "/safety-checklist",
    section: "settings",
    gate: "safetyChecklist",
  },
  { id: "team", suffix: "/settings/team", section: "settings", gate: "team" },
  { id: "waivers", suffix: "/settings/waivers", section: "settings", gate: "waivers" },
  // `/me` pages are about the reader: ungated, so a role without Settings keeps a door.
  { id: "calendarFeed", suffix: "/me/calendar", section: "settings" },
  { id: "emailSettings", suffix: "/me/email", section: "settings" },
  { id: "security", suffix: "/me/security", section: "settings" },
  {
    id: "activity",
    suffix: "/settings/activity",
    section: "settings",
    gate: "settings",
  },
  { id: "settings", suffix: "/settings", section: "settings", gate: "settings" },
];

/** The tabs a section shows under its title (ADR 20261001-logbook). */
export const STAFF_SECTION_TABS = {
  courses: ["courses", "courseFollowUp"],
  gear: ["gear", "workOrders"],
  inbox: ["inbox", "requests", "reviews"],
  money: ["orders", "promoCodes", "reports"],
  safety: ["safety", "drills"],
} as const satisfies Partial<Record<StaffSection, readonly StaffDestinationId[]>>;

export type TabbedStaffSection = keyof typeof STAFF_SECTION_TABS;

/** A tab's word where it differs from the destination's label. */
export const STAFF_SECTION_TAB_LABEL_KEYS: Partial<Record<StaffDestinationId, StaffMessageKey>> = {
  gear: "shared.shopNavLinks.registerTab",
  safety: "shared.shopNavLinks.safetyOverviewTab",
};

/** The tabs this viewer sees for a section, in order; a gated tab is absent. */
export function staffSectionTabs(
  section: TabbedStaffSection,
  gates: StaffDestinationGates,
  switches: ShopSwitchesOn,
): readonly StaffDestination[] {
  return STAFF_SECTION_TABS[section]
    .map((id) => staffDestination(id))
    .filter(
      (destination) =>
        passesGate(destination, gates) && staffDestinationOffered(destination, switches),
    );
}

export function staffShopRoot(shopSlug: string): string {
  return `/shop/${shopSlug}`;
}

/** Everything below `/shop/<shopSlug>` for one destination; an act adds its panel query. */
export function staffDestinationSuffix(destination: StaffDestination): string {
  return destination.query ? `${destination.suffix}?${destination.query}` : destination.suffix;
}

export function staffDestinationHref(root: string, destination: StaffDestination): string {
  return `${root}${staffDestinationSuffix(destination)}`;
}

/** One destination by id, so a caller never hand-writes the path. */
export function staffDestination(id: StaffDestinationId): StaffDestination {
  const destination = STAFF_DESTINATIONS.find((candidate) => candidate.id === id);
  if (!destination) throw new Error(`unregistered staff destination: ${id}`);
  return destination;
}

function passesGate(destination: StaffDestination, gates: StaffDestinationGates): boolean {
  return destination.gate === undefined || gates[destination.gate];
}

function staffDestinationOffered(destination: StaffDestination, switches: ShopSwitchesOn): boolean {
  const features = destinationSwitches(destination.id);
  return features === null || features.some((feature) => switches[feature]);
}

export function visibleStaffDestinations(
  gates: StaffDestinationGates,
): readonly StaffDestination[] {
  return STAFF_DESTINATIONS.filter((destination) => passesGate(destination, gates));
}

export type StaffNavItem = { section: StaffSection; destination: StaffDestination };

/**
 * The sections this viewer's nav shows, in order. A row whose lead is gated away opens the first
 * visible destination; Settings goes when only the calendar feed is left, which a row called
 * "Settings" opening would misname.
 */
export function staffNavSections(
  gates: StaffDestinationGates,
  offers: StaffNavOffers,
): readonly StaffNavItem[] {
  const visible = visibleStaffDestinations(gates).filter((destination) =>
    staffDestinationOffered(destination, offers.switches),
  );
  const items: StaffNavItem[] = [];
  for (const { section, id } of STAFF_NAV_SECTIONS) {
    if (!sectionOffered(section, offers)) continue;
    const lead = visible.find((destination) => destination.id === id);
    const destination =
      lead ??
      (section === "settings"
        ? undefined
        : visible.find((candidate) => candidate.section === section));
    if (destination) items.push({ section, destination });
  }
  return items;
}

export function staffPaletteDestinations(
  gates: StaffDestinationGates,
  switches: ShopSwitchesOn = ALL_SWITCHES_ON,
): readonly StaffDestination[] {
  return visibleStaffDestinations(gates).filter((destination) =>
    staffDestinationOffered(destination, switches),
  );
}

/** How much of `pathname` the prefix `href` claims; the shop root claims only an exact match. */
function claimedLength(pathname: string, href: string, root: string): number {
  if (href === root) return pathname === root ? href.length : 0;
  return pathname === href || pathname.startsWith(`${href}/`) ? href.length : 0;
}

function destinationClaim(pathname: string, root: string, destination: StaffDestination): number {
  let longest = claimedLength(pathname, `${root}${destination.suffix}`, root);
  for (const prefix of destination.alsoMatch ?? []) {
    longest = Math.max(longest, claimedLength(pathname, `${root}${prefix}`, root));
  }
  return longest;
}

/** The destination this page belongs to: the longest claim wins, ties fall to registry order. */
export function currentStaffDestination(
  pathname: string,
  root: string,
  gates: StaffDestinationGates,
): StaffDestination | null {
  let current: StaffDestination | null = null;
  let longest = 0;
  for (const destination of visibleStaffDestinations(gates)) {
    const claim = destinationClaim(pathname, root, destination);
    if (claim > longest) {
      current = destination;
      longest = claim;
    }
  }
  return current;
}

export function currentStaffSection(
  pathname: string,
  root: string,
  gates: StaffDestinationGates,
): StaffSection | null {
  return currentStaffDestination(pathname, root, gates)?.section ?? null;
}

/**
 * Whether this destination's own link is the page being read (`aria-current="page"` versus
 * `"true"` for a lit section). Compares the href, not the id: `alsoMatch` resolves a departure to
 * the board while the board's link does not open it.
 */
export function isStaffDestinationPage(
  pathname: string,
  root: string,
  destination: StaffDestination,
): boolean {
  return pathname === staffDestinationHref(root, destination);
}

/** About the reader, opened from the identity menu ungated (`settings-doors.test.ts`). */
export const MY_ACCOUNT_DESTINATION_IDS = ["security", "calendarFeed", "emailSettings"] as const;
