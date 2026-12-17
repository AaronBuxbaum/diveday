import type { AssistDarkReason } from "@/features/ai/claude";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { SHOP_FEATURES, type ShopFeature, type ShopSwitch } from "@/lib/shop-setup/shop-features";

/** **The Features page's one list**: every on/off switch a shop owns, once. */
export type FeatureRowGate = "settings" | "payments" | "team";

/** Every switch on the page (`ShopSwitch` in `shop-features.ts`). */
export type FeatureRowId = ShopSwitch;

/** The small headings the list falls under, in page order. */
export const FEATURE_GROUPS = ["diving", "bookings", "divers", "crew", "claude"] as const;
type FeatureGroup = (typeof FEATURE_GROUPS)[number];

export type FeatureRow = {
  id: FeatureRowId;
  group: FeatureGroup;
  gate: FeatureRowGate;
  /** The row's name, on the page and in ⌘K. */
  headingKey: StaffMessageKey;
  /** Where its value settings live; shown beside the switch once it is on. */
  link?: {
    path: string;
    labelKey:
      | "settings.features.crewTarget"
      | "settings.features.boats"
      | "settings.features.buddyCredit";
  };
};

/** An optional feature's row: its words follow `settings.main.features.<id>`. */
function optional(id: ShopFeature, group: FeatureGroup, gate: FeatureRowGate): FeatureRow {
  return { id, group, gate, headingKey: `settings.main.features.${id}.heading` };
}

/** The rows in page order, grouped. */
export const FEATURE_ROWS: readonly FeatureRow[] = [
  {
    id: "divingOptions",
    group: "diving",
    gate: "settings",
    headingKey: "boats.divingOptionsHeading",
    link: { path: "/boats", labelKey: "settings.features.boats" },
  },
  optional("buddyTeams", "diving", "settings"),
  optional("hotelPickup", "diving", "settings"),
  optional("publicConditions", "diving", "settings"),
  optional("morningReport", "diving", "settings"),
  optional("fieldGuide", "diving", "settings"),
  optional("conservation", "diving", "settings"),
  optional("publicStaffProfiles", "diving", "settings"),
  optional("dateRequests", "bookings", "settings"),
  optional("privateCharters", "bookings", "settings"),
  optional("lastMinuteList", "bookings", "settings"),
  optional("promoCodes", "bookings", "payments"),
  optional("divePackages", "bookings", "payments"),
  optional("tips", "bookings", "payments"),
  { id: "tax", group: "bookings", gate: "payments", headingKey: "settings.main.tax.heading" },
  optional("checkoutRecovery", "bookings", "settings"),
  optional("walletPasses", "bookings", "settings"),
  {
    ...optional("buddyLinks", "bookings", "settings"),
    link: { path: "/settings#buddyCredit", labelKey: "settings.features.buddyCredit" },
  },
  optional("selfRegistration", "bookings", "settings"),
  optional("waitlist", "bookings", "settings"),
  optional("pastDiverInvites", "bookings", "settings"),
  optional("partnerLinks", "bookings", "settings"),
  optional("embeds", "bookings", "settings"),
  optional("seatSoldAlerts", "bookings", "settings"),
  optional("reviews", "divers", "settings"),
  optional("publicYear", "divers", "settings"),
  optional("safetyRecord", "divers", "settings"),
  optional("padiChecks", "divers", "settings"),
  optional("courses", "divers", "settings"),
  optional("computerDives", "divers", "settings"),
  optional("sightings", "divers", "settings"),
  optional("diverPhotos", "divers", "settings"),
  optional("weekOutReminder", "divers", "settings"),
  optional("helpRequests", "divers", "settings"),
  {
    id: "crewSchedule",
    group: "crew",
    gate: "team",
    headingKey: "settings.main.crewSchedule.heading",
    link: { path: "/settings#crewSchedule", labelKey: "settings.features.crewTarget" },
  },
  optional("coursePulse", "crew", "settings"),
  optional("workOrders", "crew", "settings"),
  optional("lostFound", "crew", "settings"),
  optional("claudeSuggestions", "claude", "settings"),
  optional("recapAutoApprove", "claude", "settings"),
];

/** Whether `id` is one of the optional features in `shop-features.ts`. */
export function isOptionalFeature(id: FeatureRowId): id is ShopFeature {
  return (SHOP_FEATURES as readonly string[]).includes(id);
}

/**
 * Why the AI suggestions stay hidden with their switch on, so the switch never reads on while every
 * page says they are off.
 */
const DARK_WHILE_ON: Record<Exclude<AssistDarkReason, "shop_off">, StaffMessageKey> = {
  no_key: "settings.main.features.claudeSuggestions.dark.noProvider",
  external_http_disabled: "settings.main.features.claudeSuggestions.dark.noProvider",
  over_cap: "settings.main.features.claudeSuggestions.dark.overCap",
  demo_over_cap: "settings.main.features.claudeSuggestions.dark.demoOverCap",
};

/** The line under the AI switch, or null when there is nothing to explain. */
export function darkWhileOnKey(reason: AssistDarkReason | null): StaffMessageKey | null {
  return reason === null || reason === "shop_off" ? null : DARK_WHILE_ON[reason];
}

/** The notes-for-AI form's anchor under the AI switch, and its `saved` id. */
export const REPLY_NOTES_ROW = "replyNotes";
