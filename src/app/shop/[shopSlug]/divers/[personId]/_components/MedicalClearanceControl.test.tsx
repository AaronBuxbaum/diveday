// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import { MedicalClearanceControl } from "./MedicalClearanceControl";

/**
 * **The confirmation an earlier physician letter needs**: the
 * form asks for it only when the diver holds an earlier referral a letter could
 * have been written for, and names that referral's date.
 */
afterEach(cleanup);

function open(earlierReferralOn: string | null, diverFormRecordId: string | null = null) {
  renderStaff(
    <MedicalClearanceControl
      action={() => {}}
      earlierReferralOn={earlierReferralOn}
      today="2026-10-20"
      defaultOpen
      diverFormRecordId={diverFormRecordId}
    />,
  );
}

describe("MedicalClearanceControl", () => {
  it("asks for the confirmation, unticked, naming the earlier referral", () => {
    open("Jul 18, 2026");
    const box = screen.getByRole("checkbox", { name: /referral signed Jul 18, 2026/ });
    expect(box).not.toBeChecked();
    expect(box).toHaveAttribute("name", "earlierLetterConfirmed");
  });

  it("asks nothing extra when there is no earlier referral", () => {
    open(null);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("offers the form the diver sent, unticked, carrying its release", () => {
    open(null, "rec-1");
    const box = screen.getByRole("checkbox", {
      name: /^Use the form the diver sent as the evaluation/,
    });
    expect(box).not.toBeChecked();
    expect(box).toHaveAttribute("name", "diverFormRecordId");
    expect(box).toHaveAttribute("value", "rec-1");
  });
});
