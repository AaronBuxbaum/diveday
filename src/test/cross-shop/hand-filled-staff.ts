import { getOrCreateLiveLinks } from "@/db/bookings/booking-capabilities";
import { recordNoteLine } from "@/db/platform/operations";
import { loadIncidentViewer } from "@/db/safety/incident-report-access";
import { followScheduleEdit } from "@/db/trips/trips-record-days";
import { DAY_MS } from "@/lib/time/clock";
import { instance } from "@/test/narrow";
import type { DatabaseFunction, HandFill, Perspective } from "./plan";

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
  [loadIncidentViewer, (p) => [ownerOnTrip(p)]],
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
];
