// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { ReviewHideForm } from "./ReviewHideForm";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const props = {
  reviewId: "review-1",
  action: vi.fn(async () => {}),
  reasons: [
    { value: "spam", label: "Spam" },
    { value: "other", label: "Something else" },
  ],
};

describe("ReviewHideForm", () => {
  it("does not render the free-text field until Something else is selected", async () => {
    const user = userEvent.setup();
    renderStaff(<ReviewHideForm {...props} />);

    expect(screen.queryByLabelText("What happened")).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(staff("reviews.hideReasonLabel")), "other");
    const note = screen.getByLabelText("What happened");
    expect(note).toBeInTheDocument();
    expect(note).toBeRequired();
    expect(note).not.toHaveAttribute("placeholder");

    await user.selectOptions(screen.getByLabelText(staff("reviews.hideReasonLabel")), "spam");
    expect(screen.queryByLabelText("What happened")).not.toBeInTheDocument();
  });
});
