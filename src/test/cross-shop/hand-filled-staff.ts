import { canPerson, readActiveStaffRoles, requireActiveStaffId } from "@/db/accounts/authz";
import { dismissOrientation, getAccountIdForPerson } from "@/db/accounts/user-accounts";
import { createChecklistItem } from "@/db/boarding/pre-departure-check";
import { activeCertificationReviewerId } from "@/db/boarding/readiness/certifications";
import { getOrCreateLiveLinks } from "@/db/bookings/booking-capabilities";
import { mintBookingCapabilities } from "@/db/bookings/booking-capability-batch";
import { gearItemKindsById } from "@/db/gear/gear-availability";
import { recordNoteLine } from "@/db/platform/operations";
import { loadIncidentViewer } from "@/db/safety/incident-report-access";
import {
  getIncidentReportPage,
  mayStartTripIncidentReport,
} from "@/db/safety/incident-report-reads";
import {
  setShopContact,
  setShopCrewLead,
  setShopEmergencyReference,
  setShopProfile,
  setShopReopensOn,
  setShopReviewUrl,
  setShopTimezone,
} from "@/db/shop-setup/shops";
import { getDiveSiteBySlug } from "@/db/sites/dive-sites";
import { followScheduleEdit } from "@/db/trips/trips-record-days";
import { activeStaffAttestorId } from "@/db/waivers/waivers-in-person";
import { DAY_MS } from "@/lib/time/clock";
import { instance } from "@/test/narrow";
import type { DatabaseFunction, HandFill, Perspective } from "./plan";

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

export const STAFF_HAND_FILLED: ReadonlyArray<[DatabaseFunction, HandFill]> = [
  [readActiveStaffRoles, ownerAt],
  [requireActiveStaffId, ownerAt],
  [canPerson, (p) => [...ownerAt(p), "editDiveSites"]],
  [
    getAccountIdForPerson,
    ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId }],
  ],
  [dismissOrientation, ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId }]],
  [
    createChecklistItem,
    ({ shop, values }) => [{ shopId: shop.id, personId: values.targetOwnerId, label: "Swept" }],
  ],
  [activeStaffAttestorId, ownerAt],
  [activeCertificationReviewerId, ownerAt],
  [loadIncidentViewer, (p) => [ownerOnTrip(p)]],
  [mayStartTripIncidentReport, (p) => [ownerOnTrip(p)]],
  [getIncidentReportPage, (p) => [{ ...ownerOnTrip(p), reportId: p.values.reportId }]],
  [
    getOrCreateLiveLinks,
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
    mintBookingCapabilities,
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
    recordNoteLine,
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
    followScheduleEdit,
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
  [getDiveSiteBySlug, ({ shop }) => [shop.id, "molasses-reef"]],
  [gearItemKindsById, ({ shop, values }) => [shop.id, values.gearItemIds]],
  [setShopReviewUrl, ({ shop }) => [shop.id, "https://example.com/swept"]],
  [setShopCrewLead, ({ shop }) => [shop.id, 17]],
  [setShopProfile, ({ shop }) => [shop.id, { tagline: "Swept" }]],
  [setShopReopensOn, ({ shop }) => [shop.id, "2031-03-01"]],
  [setShopTimezone, ({ shop }) => [shop.id, "Pacific/Auckland"]],
  [
    setShopContact,
    ({ shop }) => [shop.id, { contactEmail: "swept@example.com", contactPhone: "" }],
  ],
  [
    setShopEmergencyReference,
    ({ shop }) => [shop.id, { lines: [], vessel: "Swept", shoreContact: "", plan: "" }],
  ],
];
