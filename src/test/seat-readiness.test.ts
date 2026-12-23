import { expect, it } from "vitest";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { aSeatReadiness, aSignedRelease } from "@/test/seat-readiness";
import { aTripRequirement } from "@/test/trip-requirement";

const requirement = aTripRequirement({ requiresPayment: true });
const money = { paymentStatus: "deposit_paid", paidOnlyExtras: true } as const;

it("the product holds a seat whose only payment was a rental", () => {
  const { blockers } = calculateReadiness({
    requirement,
    waiver: aSignedRelease(),
    certifications: [],
    ...money,
    participantType: "diver",
    timezone: "America/New_York",
  });
  expect(blockers).toEqual([{ code: "payment_due" }]);
});

it("the shared builder states the same hold", () => {
  const seat = aSeatReadiness(["payment_due"], { requirement, ...money });
  expect(seat.readiness.blockers).toEqual([{ code: "payment_due" }]);
});
