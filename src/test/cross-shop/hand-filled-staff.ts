import { DAY_MS } from "@/lib/time/clock";
import { instance } from "@/test/narrow";
import type { HandFill, Perspective } from "./plan";

/**
 * Calls that need shop A's staffer, two of its seats, or a value of the shop's own settings. The fixture's
 * `personId` is a diver, so a function that asks who may act answers both shops alike until it is handed the owner.
 */

const ownerAt: HandFill = ({ shop, values }) => [shop.id, values.targetOwnerId];

const ownerOnTrip = ({ shop, values }: Perspective) => ({
  shopId: shop.id,
  tripId: values.tripId,
  personId: values.targetOwnerId,
});

const seatsExpiring = ({ values }: Perspective, field: string) =>
  instance(values.bookingIds, Array).map((bookingId) => ({
    bookingId,
    [field]: new Date(instance(values.now, Date).getTime() + DAY_MS),
  }));

export const STAFF_HAND_FILLED: ReadonlyArray<[string, HandFill]> = [
  ["accounts/authz.ts:readActiveStaffRoles", ownerAt],
  ["accounts/authz.ts:requireActiveStaffId", ownerAt],
  ["accounts/authz.ts:canPerson", (p) => [...ownerAt(p), "editDiveSites"]],
  [
    "accounts/user-accounts.ts:getAccountIdForPerson",
    ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId }],
  ],
  [
    "accounts/user-accounts.ts:dismissOrientation",
    ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId }],
  ],
  [
    "boarding/pre-departure-check.ts:createChecklistItem",
    ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId, label: "Swept" }],
  ],
  ["waivers/waivers-in-person.ts:activeStaffAttestorId", ownerAt],
  ["boarding/readiness/certifications.ts:activeCertificationReviewerId", ownerAt],
  ["safety/incident-report-access.ts:loadIncidentViewer", (p) => [ownerOnTrip(p)]],
  ["safety/incident-report-reads.ts:mayStartTripIncidentReport", (p) => [ownerOnTrip(p)]],
  [
    "safety/incident-report-reads.ts:getIncidentReportPage",
    (p) => [{ ...ownerOnTrip(p), reportId: p.values.reportId }],
  ],
  [
    "bookings/booking-capabilities.ts:getOrCreateLiveLinks",
    (p) => [
      {
        shopId: p.shop.id,
        purpose: "readiness",
        delivered: false,
        now: p.values.now,
        seats: seatsExpiring(p, "expiresAt"),
      },
    ],
  ],
  [
    "bookings/booking-capability-batch.ts:mintBookingCapabilities",
    (p) => [
      {
        shopId: p.shop.id,
        purpose: "readiness",
        now: p.values.now,
        seats: seatsExpiring(p, "tripEndsAt"),
      },
    ],
  ],
  [
    "platform/operations.ts:recordNoteLine",
    ({ shop, values }) => [
      {
        shopId: shop.id,
        tripId: values.tripId,
        bookingId: values.bookingId,
        actorPersonId: values.actorPersonId,
        code: "note_added",
        actor: "Swept",
        diver: "Swept",
      },
    ],
  ],
  [
    "trips/trips-record-days.ts:followScheduleEdit",
    ({ shop, values }) => {
      const startsAt = instance(values.now, Date);
      const day = (days: number) => ({
        startsAt: new Date(startsAt.getTime() + days * DAY_MS),
        endsAt: new Date(startsAt.getTime() + days * DAY_MS + DAY_MS / 6),
      });
      return [
        { shopId: shop.id, tripId: values.tripId, before: day(1), after: day(3), now: startsAt },
      ];
    },
  ],
  ["sites/dive-sites.ts:getDiveSiteBySlug", ({ shop }) => [shop.id, "molasses-reef"]],
  [
    "gear/gear-availability.ts:gearItemKindsById",
    ({ shop, values }) => [shop.id, values.gearItemIds],
  ],
  ["shop-setup/shops.ts:setShopReviewUrl", ({ shop }) => [shop.id, "https://example.com/swept"]],
  ["shop-setup/shops.ts:setShopCrewLead", ({ shop }) => [shop.id, 17]],
  ["shop-setup/shops.ts:setShopProfile", ({ shop }) => [shop.id, { tagline: "Swept" }]],
  ["shop-setup/shops.ts:setShopReopensOn", ({ shop }) => [shop.id, "2031-03-01"]],
  ["shop-setup/shops.ts:setShopTimezone", ({ shop }) => [shop.id, "Pacific/Auckland"]],
  [
    "shop-setup/shops.ts:setShopContact",
    ({ shop }) => [shop.id, { contactEmail: "swept@example.com", contactPhone: "" }],
  ],
  [
    "shop-setup/shops.ts:setShopEmergencyReference",
    ({ shop }) => [shop.id, { lines: [], vessel: "Swept", shoreContact: "", plan: "" }],
  ],
];
