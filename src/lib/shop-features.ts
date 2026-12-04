/**
 * **The optional features a shop can switch off** (ADR
 * 20261005-optional-shop-features).
 *
 * Each is a boolean on `shops`, on by default, and each is a feature a shop
 * can run without: DiveDay's own star ratings,
 * divers asking for a day that is not on the board, the last-minute deals
 * list, tips on the recap, the shopfront's "Our year", the PADI checks
 * (beta), Claude suggestions (ADR 20261018-claude-assists; off, every
 * assist is dark), lost and found, gear servicing (work orders), promo codes,
 * dive packages, hotel pickups, abandoned-checkout emails, bring-a-buddy
 * links, marine-life sightings, recap photos, counter QR
 * self-registration, the waitlist, past-diver invites, day-of help requests,
 * partner links, the week-out reminder, the marine forecast, the Morning Report and the dive-site
 * field guide, private charters asked for on the date-request form, and the
 * computer dive files on a diver's record, teaching courses, the widgets a shop frames on
 * its own website, and the hourly seat-sold email to the desk (the one feature that starts off:
 * `OFF_BY_DECISION`, with the public safety record, which a shop publishes only by choosing to). Off hides the feature on every surface that offers it and deletes
 * nothing, so turning it back on finds everything where it was.
 *
 * **Every feature starts on for a new shop** (Aaron, 2026-10-23). "Our year"
 * and the PADI checks used to wait for the shop's yes (H-20261014-padi-divechek) and recap
 * highlights without a tap for the crew's; a shop now turns off what it does
 * not want on the Features page. The PADI rule is `agencyCheckOffered` in
 * `agency-check.ts`.
 *
 * The crew schedule is the same idea with its own rule (`crew-schedule.ts`),
 * because switching it off also has to keep a safety count honest.
 */
export const SHOP_FEATURES = [
  "walletPasses",
  "reviews",
  "conservation",
  "coursePulse",
  "dateRequests",
  "lastMinuteList",
  "tips",
  "publicYear",
  "safetyRecord",
  "padiChecks",
  "claudeSuggestions",
  "recapAutoApprove",
  "lostFound",
  "workOrders",
  "promoCodes",
  "divePackages",
  "hotelPickup",
  "checkoutRecovery",
  "buddyLinks",
  "buddyTeams",
  "sightings",
  "diverPhotos",
  "selfRegistration",
  "waitlist",
  "pastDiverInvites",
  "helpRequests",
  "partnerLinks",
  "weekOutReminder",
  "publicConditions",
  "morningReport",
  "fieldGuide",
  "seatSoldAlerts",
  "privateCharters",
  "publicStaffProfiles",
  "computerDives",
  "courses",
  "embeds",
] as const;

export type ShopFeature = (typeof SHOP_FEATURES)[number];

/**
 * The features that start **off** for a new shop, against Aaron's 2026-10-23
 * "every feature starts on". Seat-sold alerts add mail to a personal inbox, so
 * the shop asks for them (loop 5, row 8; Aaron, "off by default"). The public
 * safety record is a claim about the shop's own practice, so the owner
 * publishes it by choosing to (issue #4255). The Morning Report publishes the
 * crew's own words under the shop's name, so the owner turns it on.
 */
export const OFF_BY_DECISION: readonly ShopFeature[] = [
  "seatSoldAlerts",
  "safetyRecord",
  "morningReport",
];

/** The `shops` columns behind each feature, as Drizzle names them. */
export const SHOP_FEATURE_COLUMNS = {
  walletPasses: "walletPassesEnabled",
  reviews: "reviewsEnabled",
  conservation: "conservationEnabled",
  coursePulse: "coursePulseEnabled",
  dateRequests: "dateRequestsEnabled",
  lastMinuteList: "lastMinuteListEnabled",
  tips: "tipsEnabled",
  publicYear: "publicYearEnabled",
  safetyRecord: "safetyRecordEnabled",
  padiChecks: "padiChecksEnabled",
  claudeSuggestions: "claudeSuggestionsEnabled",
  recapAutoApprove: "recapAssistAutoApprove",
  lostFound: "lostFoundEnabled",
  workOrders: "workOrdersEnabled",
  promoCodes: "promoCodesEnabled",
  divePackages: "divePackagesEnabled",
  hotelPickup: "offersHotelPickup",
  checkoutRecovery: "checkoutRecoveryEnabled",
  buddyLinks: "buddyLinksEnabled",
  buddyTeams: "buddyTeamsEnabled",
  sightings: "sightingsEnabled",
  diverPhotos: "diverPhotosEnabled",
  selfRegistration: "selfRegistrationEnabled",
  waitlist: "waitlistEnabled",
  pastDiverInvites: "pastDiverInvitesEnabled",
  helpRequests: "helpRequestsEnabled",
  partnerLinks: "partnerLinksEnabled",
  weekOutReminder: "weekOutReminderEnabled",
  publicConditions: "publicConditionsEnabled",
  morningReport: "morningReportEnabled",
  fieldGuide: "fieldGuideEnabled",
  seatSoldAlerts: "seatSoldAlertsEnabled",
  privateCharters: "privateChartersEnabled",
  publicStaffProfiles: "publicStaffProfilesEnabled",
  computerDives: "computerDivesEnabled",
  courses: "coursesEnabled",
  embeds: "embedsEnabled",
} as const satisfies Record<ShopFeature, string>;

export type ShopFeatureColumn = (typeof SHOP_FEATURE_COLUMNS)[ShopFeature];

export type ShopFeatureFlags = Record<ShopFeatureColumn, boolean>;

/** Whether the shop offers one optional feature. */
export function shopOffers(shop: ShopFeatureFlags, feature: ShopFeature): boolean {
  return shop[SHOP_FEATURE_COLUMNS[feature]];
}

/**
 * **Every switch on the Features page**: the optional features above plus the
 * three with rules of their own (the crew schedule, Stripe Tax, and which kinds
 * of diving the shop runs). The guard in `feature-coverage.ts` maps every
 * staff destination and every boolean on `shops` to one of these, or to a
 * written reason it is core.
 */
export type ShopSwitch = ShopFeature | "crewSchedule" | "tax" | "divingOptions";

/** The columns `shopSwitchesOn` reads. */
export type ShopSwitchFlags = ShopFeatureFlags & {
  crewScheduleEnabled: boolean;
  taxEnabled: boolean;
  hasBoatDiving: boolean;
  hasShoreDiving: boolean;
  hasPoolDiving: boolean;
};

/** Which switches are on, by switch. Plain booleans, so it crosses to a Client Component. */
export type ShopSwitchesOn = Record<ShopSwitch, boolean>;

/**
 * Every switch's state for one shop. Diving is on while any kind is (the
 * Features page refuses all three off); the boats register keeps its own gate
 * on boat diving (`staffDestinationGates`).
 */
export function shopSwitchesOn(shop: ShopSwitchFlags): ShopSwitchesOn {
  const on = Object.fromEntries(
    SHOP_FEATURES.map((feature) => [feature, shopOffers(shop, feature)]),
  ) as Record<ShopFeature, boolean>;
  return {
    ...on,
    crewSchedule: shop.crewScheduleEnabled,
    tax: shop.taxEnabled,
    divingOptions: shop.hasBoatDiving || shop.hasShoreDiving || shop.hasPoolDiving,
  };
}

/** Every switch on: the shape a caller with no shop row to read assumes. */
export const ALL_SWITCHES_ON: ShopSwitchesOn = {
  ...(Object.fromEntries(SHOP_FEATURES.map((feature) => [feature, true])) as Record<
    ShopFeature,
    boolean
  >),
  crewSchedule: true,
  tax: true,
  divingOptions: true,
};
