import { describe, expect, it } from "vitest";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import { heldSeatBlockers } from "./identity-match";

describe("heldSeatBlockers", () => {
  it("leaves an unheld seat's blockers alone", () => {
    const blockers: ReadinessBlocker[] = [
      { code: "waiver_not_sent" },
      { code: "certification_missing" },
    ];
    expect(heldSeatBlockers(blockers)).toEqual(blockers);
  });

  it("keeps only the identity question and the seat's own payment on a held seat", () => {
    expect(
      heldSeatBlockers([
        { code: "identity_unconfirmed" },
        { code: "medical_review" },
        { code: "certification_missing" },
        { code: "payment_due" },
      ]).map((blocker) => blocker.code),
    ).toEqual(["identity_unconfirmed", "payment_due"]);
  });

  it("keeps the blockers about the system, which no identity answer clears", () => {
    expect(
      heldSeatBlockers([
        { code: "identity_unconfirmed" },
        { code: "readiness_unavailable" },
        { code: "requirements_not_configured" },
        { code: "under_minimum_age" },
      ]).map((blocker) => blocker.code),
    ).toEqual(["identity_unconfirmed", "readiness_unavailable", "requirements_not_configured"]);
  });
});
