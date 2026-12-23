import { expect, it } from "vitest";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { aSignedRelease } from "@/test/seat-readiness";
import { aTripRequirement } from "@/test/trip-requirement";

it.each([
  { paidOnlyExtras: true, blockers: [{ code: "payment_due" }] },
  { paidOnlyExtras: false, blockers: [] },
])(
  "holds a part refunded seat for its fare only when the money was for a rental: $paidOnlyExtras",
  ({ paidOnlyExtras, blockers }) => {
    const readiness = calculateReadiness({
      requirement: aTripRequirement({ requiresPayment: true }),
      waiver: aSignedRelease(),
      certifications: [],
      paymentStatus: "partly_refunded",
      paidOnlyExtras,
      participantType: "diver",
      timezone: "America/New_York",
    });
    expect(readiness.blockers).toEqual(blockers);
  },
);
