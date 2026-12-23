import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { can, type Role } from "@/lib/accounts/authz";
import { FEATURE_ROWS, type FeatureRowGate } from "./features/feature-rows";

/**
 * The settings hub's one list of groups, in render order: **Basics**, the nine a shop
 * sets in its first month, then eight split by who the setting is about. It was twelve,
 * with rows filed by where they were built (a staffer's own email under
 * Notifications, a login's password beside the shop's subscription, "Rarely
 * changed" for how often a row is opened). What is about the reader (security,
 * calendar feed, email) is **My account** in the identity menu, not here; the
 * shop's registers (dive sites, boats, trip tags, the checklist) are doors in
 * Shop; Export, Backups, Import and Integrations are the four pages of Your data.
 * `page-body.tsx` renders its sections from this one list. It remains a
 * registry rather than local constants so a new section cannot drift from the
 * hub's section order or its test coverage.
 *
 * It used to carry a second list, `SETTINGS_DESTINATIONS`: the six full-page
 * settings surfaces, which a sub-nav card rendered as grouped pills above
 * every one of their `<h1>`s. That card is gone (a sub-page's way back is now
 * its own eyebrow, linked to the parent the route tree reads off its URL); what stands in its place
 * is not that card returning but `SETTINGS_RAIL_ROWS` below — a left rail at
 * `lg` and up only, never above the phone's content (ADR
 * 20260827-clearwater-surface-language, decision 6).
 */
export const SETTINGS_GROUPS = [
  { id: "basics", labelKey: "settings.main.groups.basics" },
  { id: "shop", labelKey: "settings.main.groups.shop" },
  { id: "team", labelKey: "settings.main.groups.team" },
  { id: "bookings", labelKey: "settings.main.groups.bookings" },
  { id: "money", labelKey: "settings.main.groups.money" },
  { id: "messages", labelKey: "settings.main.groups.messages" },
  { id: "website", labelKey: "settings.main.groups.website" },
  { id: "features", labelKey: "settings.main.groups.features" },
  { id: "data", labelKey: "settings.main.groups.data" },
] as const satisfies readonly { id: string; labelKey: StaffMessageKey }[];

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

export const BASICS_GROUP_ID = "basics" satisfies SettingsGroupId;

/** A permission (or shop-shape) condition a rail row shares with the hub row it points at. */
export type SettingsRailGate =
  | "payments"
  | "team"
  | "waivers"
  | "messaging"
  | "boats"
  | "billing"
  | "selfRegistration"
  | "embeds";

/**
 * The one warning a rail row may carry, named as a code rather than a
 * sentence: the panel resolves it from the same summary reader the hub row
 * already uses (`canAcceptPayments`), never from a query of the rail's own.
 */
type SettingsRailBadgeSource = "payments";

/** One row of the rail. */
type SettingsRailRowSpec = {
  id: string;
  labelKey: StaffMessageKey;
  group: SettingsGroupId;
  // A section's id is its `#fragment` on the hub.
  target:
    | { kind: "section"; id: string }
    | { kind: "group"; id: SettingsGroupId }
    | { kind: "route"; path: string; also?: readonly string[] };
  gate?: SettingsRailGate;
  badgeSource?: SettingsRailBadgeSource;
};

/**
 * **The whole settings map, in the pane's own order** — ADR 20260827-clearwater-surface-language,
 * decision 6.
 */
const RAIL_ROWS = [
  {
    id: "overview",
    labelKey: "settings.main.rail.overview",
    group: "basics",
    target: { kind: "group", id: "basics" },
  },
  {
    id: "contact",
    labelKey: "settings.main.contact.heading",
    group: "basics",
    target: { kind: "section", id: "contact" },
  },
  {
    id: "profile",
    labelKey: "settings.main.profile.heading",
    group: "basics",
    target: { kind: "route", path: "/settings/profile" },
  },
  {
    id: "timezone",
    labelKey: "settings.main.timezone.heading",
    group: "basics",
    target: { kind: "section", id: "timezone" },
  },
  {
    id: "units",
    labelKey: "settings.main.units.heading",
    group: "basics",
    target: { kind: "section", id: "units" },
  },
  {
    id: "team",
    labelKey: "settings.main.team.heading",
    group: "basics",
    target: { kind: "route", path: "/settings/team" },
    gate: "team",
  },
  {
    id: "waivers",
    labelKey: "settings.main.waivers.heading",
    group: "basics",
    target: { kind: "route", path: "/settings/waivers" },
    gate: "waivers",
  },
  {
    id: "stripe",
    labelKey: "settings.main.stripe.rowHeading",
    group: "basics",
    target: { kind: "section", id: "stripe" },
    gate: "payments",
    badgeSource: "payments",
  },
  {
    id: "tripDefaults",
    labelKey: "settings.tripDefaults.heading",
    group: "basics",
    target: { kind: "route", path: "/settings/trip-defaults" },
  },
  {
    id: "boats",
    labelKey: "boats.heading",
    group: "basics",
    target: { kind: "route", path: "/boats" },
    gate: "boats",
  },
  {
    id: "bookkeeper",
    labelKey: "reports.bookkeeper.label",
    group: "money",
    target: { kind: "route", path: "/settings/bookkeeper" },
  },
  {
    id: "juniorBuddy",
    labelKey: "settings.main.juniorBuddy.heading",
    group: "shop",
    target: { kind: "section", id: "juniorBuddy" },
  },
  {
    id: "address",
    labelKey: "settings.main.address.heading",
    group: "shop",
    target: { kind: "section", id: "address" },
  },
  {
    id: "season",
    labelKey: "settings.main.season.heading",
    group: "shop",
    target: { kind: "section", id: "season" },
  },
  {
    id: "searchListing",
    labelKey: "settings.main.searchListing.heading",
    group: "shop",
    target: { kind: "section", id: "searchListing" },
  },
  {
    id: "emergency",
    labelKey: "settings.main.emergency.heading",
    group: "shop",
    target: { kind: "route", path: "/settings/emergency-reference" },
  },
  {
    id: "tripTags",
    labelKey: "lenses.heading",
    group: "shop",
    target: { kind: "route", path: "/trip-tags" },
  },
  {
    id: "safetyChecklist",
    labelKey: "settings.main.safetyChecklist.heading",
    group: "shop",
    target: { kind: "route", path: "/safety-checklist" },
  },
  {
    id: "crewSchedule",
    labelKey: "settings.main.crewSchedule.heading",
    group: "team",
    target: { kind: "section", id: "crewSchedule" },
    gate: "team",
  },
  {
    id: "activity",
    labelKey: "activity.log.title",
    group: "team",
    target: { kind: "route", path: "/settings/activity" },
  },
  {
    id: "counterCard",
    labelKey: "settings.main.counterQr.heading",
    group: "bookings",
    target: { kind: "section", id: "counterCard" },
    // Counter sign-up switched off on Features: no card to find.
    gate: "selfRegistration",
  },
  {
    id: "certCheck",
    labelKey: "settings.main.certCheck.heading",
    group: "bookings",
    target: { kind: "section", id: "certCheck" },
  },
  {
    id: "packing",
    labelKey: "settings.main.packing.heading",
    group: "bookings",
    target: { kind: "section", id: "packing" },
  },
  {
    id: "dockCall",
    labelKey: "settings.main.dockCall.heading",
    group: "bookings",
    target: { kind: "route", path: "/settings/dock-day" },
  },
  {
    id: "dockBoard",
    labelKey: "dock.boardHeading",
    group: "bookings",
    target: { kind: "route", path: "/settings/dock-board" },
  },
  {
    id: "rentals",
    labelKey: "settings.main.rentals.heading",
    group: "bookings",
    target: { kind: "route", path: "/settings/rentals" },
    gate: "payments",
  },
  {
    id: "passThrough",
    labelKey: "settings.main.passThrough.heading",
    group: "money",
    target: { kind: "section", id: "passThrough" },
    gate: "payments",
  },
  {
    id: "buddyCredit",
    labelKey: "settings.main.buddyCredit.heading",
    group: "money",
    target: { kind: "section", id: "buddyCredit" },
    gate: "payments",
  },
  {
    id: "billing",
    labelKey: "billing.title",
    group: "money",
    target: { kind: "route", path: "/settings/billing" },
    gate: "billing",
  },
  {
    id: "deskHours",
    labelKey: "settings.main.deskHours.heading",
    group: "messages",
    target: { kind: "section", id: "deskHours" },
  },
  {
    id: "reviewLink",
    labelKey: "settings.main.reviewLink.heading",
    group: "messages",
    target: { kind: "section", id: "reviewLink" },
  },
  {
    id: "whatsapp",
    labelKey: "settings.main.whatsapp.heading",
    group: "messages",
    target: { kind: "route", path: "/settings/whatsapp" },
    gate: "messaging",
  },
  {
    id: "diverMessages",
    labelKey: "settings.main.diverMessages.heading",
    group: "messages",
    target: { kind: "route", path: "/settings/diver-messages" },
    gate: "messaging",
  },
  {
    id: "shopPhotos",
    labelKey: "settings.main.shopPhotos.heading",
    group: "website",
    target: { kind: "section", id: "shopPhotos" },
  },
  {
    id: "embed",
    labelKey: "settings.main.embed.heading",
    group: "website",
    target: { kind: "route", path: "/settings/embed" },
    // Website widgets switched off on Features: no snippets to find.
    gate: "embeds",
  },
  {
    id: "features",
    labelKey: "settings.main.features.door",
    group: "features",
    target: { kind: "route", path: "/settings/features" },
  },
  {
    id: "export",
    labelKey: "settings.data.export",
    group: "data",
    target: { kind: "route", path: "/settings/export" },
  },
  {
    id: "backups",
    labelKey: "settings.data.backups",
    group: "data",
    target: { kind: "route", path: "/settings/backups" },
  },
  {
    id: "import",
    labelKey: "settings.data.import",
    group: "data",
    target: { kind: "route", path: "/settings/import" },
  },
  {
    id: "integrations",
    labelKey: "settings.data.integrations",
    group: "data",
    target: { kind: "route", path: "/settings/integrations" },
  },
] as const satisfies readonly SettingsRailRowSpec[];

type SectionTarget = Extract<(typeof RAIL_ROWS)[number]["target"], { kind: "section" }>;
export type SectionId = SectionTarget["id"];

/** One row of the rail, its section id narrowed to the hub's real ids. */
export type SettingsRailRow = Omit<SettingsRailRowSpec, "target"> & {
  target:
    | { kind: "section"; id: SectionId }
    | Extract<SettingsRailRowSpec["target"], { kind: "group" | "route" }>;
};

export const SETTINGS_RAIL_ROWS: readonly SettingsRailRow[] = RAIL_ROWS;

/**
 * The forms that are still **rows on the hub** each carry their own section id
 * through `?saved=<id>` (set by the action that redirects back here), so the row
 * that changed comes back *open*, with the notice rendered inside it — a closed
 * disclosure hiding a refusal would be a form the staffer cannot see failed
 * (the same rule the trip About panel's rows state).
 *
 * **A row whose editor is a list, or more than about three fields, is not on
 * this list — it has a page.** Boats, trip tags and dive packages each opened
 * onto a run of forms with a Save and a Delete on every line; what the shop
 * rents, its rental prices, the emergency reference, the dock-day rhythm and
 * the shop profile were forms of six to a dozen fields. The
 * hub is a directory, and a directory row states an answer and opens the form
 * that changes it (ADR 20260827-clearwater-surface-language, decision 6). Those
 * are `route` rows below and `SettingsDoorRow`s on the hub (dive packages has
 * since moved under Money's Discounts tab); their actions
 * redirect to their own page with a plain `?notice=`.
 *
 * **Derived, not listed**: a section is a `section` row of `SETTINGS_RAIL_ROWS`, so the
 * rail and the hub's vocabulary cannot drift. It lives here rather than in `page-body.tsx`
 * because the rail below needs
 * the same vocabulary, and two lists of section ids is exactly the drift ADR
 * 20260827-clearwater-surface-language's decision 6 would otherwise produce.
 */
export const SECTION_IDS: readonly SectionId[] = SETTINGS_RAIL_ROWS.flatMap((row) =>
  row.target.kind === "section" ? [row.target.id] : [],
);

/** Where a group's door leads: its own list on the hub, or straight to the one page it holds. */
export function settingsGroupHref(shopBasePath: string, groupId: SettingsGroupId): string {
  const [only, second] = SETTINGS_RAIL_ROWS.filter((row) => row.group === groupId);
  return only && !second ? settingsRailRowHref(shopBasePath, only) : `#${groupId}`;
}

/** The rows this reader may actually walk through, in rail order. */
export function settingsRailRowsFor(
  gates: ReadonlySet<SettingsRailGate>,
): readonly SettingsRailRow[] {
  return SETTINGS_RAIL_ROWS.filter((row) => !row.gate || gates.has(row.gate));
}

/**
 * **The rail's gates, from what a reader is.** One reading for the rail (`layout.tsx`, which passes
 * the live payment check) and the ⌘K settings shortcuts (`ShopChrome.tsx`, which passes the
 * session's).
 */
export function settingsRailGatesFor(reader: {
  canPayments: boolean;
  canManageTeam: boolean;
  canManageWaivers: boolean;
  canManageMessaging: boolean;
  canBilling: boolean;
  hasBoatDiving: boolean;
  isDemo: boolean;
  selfRegistrationEnabled: boolean;
  embedsEnabled: boolean;
}): Set<SettingsRailGate> {
  const gates = new Set<SettingsRailGate>();
  if (reader.canPayments) gates.add("payments");
  if (reader.canManageTeam) gates.add("team");
  if (reader.canManageWaivers) gates.add("waivers");
  if (reader.canManageMessaging) gates.add("messaging");
  if (reader.hasBoatDiving) gates.add("boats");
  if (reader.selfRegistrationEnabled) gates.add("selfRegistration");
  if (reader.embedsEnabled) gates.add("embeds");
  // The hub's own condition for its Billing door (`page-body.tsx`).
  if (!reader.isDemo && reader.canBilling) gates.add("billing");
  return gates;
}

function settingsRailRowHref(shopBasePath: string, row: SettingsRailRow): string {
  return row.target.kind === "route"
    ? `${shopBasePath}${row.target.path}`
    : `${shopBasePath}/settings#${row.target.id}`;
}

/** **⌘K reaches a setting** (the Settings rail's rows, by label or group). */
export function settingsShortcutsFor(
  shop: {
    hasBoatDiving: boolean;
    isDemo: boolean;
    selfRegistrationEnabled: boolean;
    embedsEnabled: boolean;
  },
  roles: readonly Role[],
  shopSlug: string,
  t: StaffTranslator,
): { id: string; label: string; group: string; href: string }[] {
  if (!can(roles, "manageShopSettings")) return [];
  const rows = settingsRailRowsFor(
    settingsRailGatesFor({
      canPayments: can(roles, "managePaymentSettings"),
      canManageTeam: can(roles, "manageStaffAccounts"),
      canManageWaivers: can(roles, "manageWaiverTemplates"),
      canManageMessaging: can(roles, "manageMessagingSettings"),
      canBilling: can(roles, "manageBilling"),
      hasBoatDiving: shop.hasBoatDiving,
      isDemo: shop.isDemo,
      selfRegistrationEnabled: shop.selfRegistrationEnabled,
      embedsEnabled: shop.embedsEnabled,
    }),
  );
  const groupLabels = new Map(SETTINGS_GROUPS.map((group) => [group.id, t(group.labelKey)]));
  const featureGates = new Set<FeatureRowGate>(["settings"]);
  if (can(roles, "managePaymentSettings")) featureGates.add("payments");
  if (can(roles, "manageStaffAccounts")) featureGates.add("team");
  return [
    ...rows.flatMap((row) =>
      row.target.kind === "group"
        ? []
        : [
            {
              id: row.id,
              label: t(row.labelKey),
              group: groupLabels.get(row.group) ?? "",
              href: settingsRailRowHref(`/shop/${shopSlug}`, row),
            },
          ],
    ),
    // The switches are rows of the Features page, not of the rail, and ⌘K is
    // where "where do I turn off tips?" is typed: each is found by name.
    ...FEATURE_ROWS.filter((row) => featureGates.has(row.gate)).map((row) => ({
      id: row.id,
      label: t(row.headingKey),
      group: groupLabels.get("features") ?? "",
      href: `/shop/${shopSlug}/settings/features#${row.id}`,
    })),
  ];
}

/** Every path a route row answers to, any `#fragment` stripped. */
function railRoutePaths(row: SettingsRailRow): readonly string[] {
  if (row.target.kind !== "route") return [];
  return [row.target.path, ...(row.target.also ?? [])].map((path) => path.split("#")[0] ?? "");
}

/**
 * **The selection model, decided in one place.** A route row wins whenever the reader is standing
 * on its path or a nested page — that is a fact the browser already has, and it beats any guess
 * about scroll. A row's `path` is shop-relative, so `basePath` (`/shop/<slug>`) is what makes it
 * comparable with the browser's own pathname.
 */
export function currentSettingsRailRowId(
  rows: readonly SettingsRailRow[],
  where: { pathname: string; basePath: string; sectionId?: string | null },
): string | null {
  const onRoute = rows.filter((row) =>
    railRoutePaths(row).some((path) => `${where.basePath}${path}` === where.pathname),
  );
  const standing =
    onRoute.find((row) => row.target.kind === "route" && !row.target.path.includes("#")) ??
    onRoute[0];
  if (standing) return standing.id;
  const ancestor = rows
    .flatMap((row) => railRoutePaths(row).map((path) => ({ row, path })))
    .filter(({ path }) => where.pathname.startsWith(`${where.basePath}${path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (ancestor) return ancestor.row.id;
  if (where.pathname !== `${where.basePath}/settings` || !where.sectionId) return null;
  const section = rows.find(
    (row) => row.target.kind !== "route" && row.target.id === where.sectionId,
  );
  return section?.id ?? null;
}
