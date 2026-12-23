import type { Boat } from "@/features/crew-and-boats/boats/store";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function aBoat(overrides: Partial<Boat> = {}): Boat {
  return {
    id: "boat-1",
    shopId: "shop-1",
    name: "Reef Runner",
    capacity: 12,
    description: null,
    photoUrl: null,
    certifiedPassengers: null,
    certifiedTotalPersons: null,
    inspectionDueOn: null,
    coiExpiresOn: null,
    registrationExpiresOn: null,
    insuranceExpiresOn: null,
    callSign: null,
    mmsi: null,
    workingChannel: null,
    outOfServiceFrom: null,
    outOfServiceUntil: null,
    outOfServiceReason: null,
    createdAt: MADE_AT,
    deletedAt: null,
    ...overrides,
  };
}
