// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { FindMyBookingForm } from "./FindMyBookingForm";

const diver = diverTranslator("en-US");

vi.mock("../actions", () => ({ requestFindMyBookingAction: vi.fn() }));

afterEach(cleanup);

/**
 * **The email box stands level with "Send my link".** The box was the stacked field's 44px beside
 * the `md` submit's 48px, and the row is `items-end`, so the button stood 4px above the box's top
 * edge.
 */
describe("FindMyBookingForm", () => {
  it("gives the email box the md height of the submit beside it", () => {
    render(
      <DiverIntlProvider
        locale="en-US"
        timeZone="America/New_York"
        namespaces={["common", "findMyBooking"]}
      >
        <FindMyBookingForm shopSlug="blue-mantis" />
      </DiverIntlProvider>,
    );
    const box = screen.getByRole("textbox", { name: "Email", hidden: true });
    const submit = screen.getByRole("button", {
      name: diver("findMyBooking.submit"),
      hidden: true,
    });
    expect(submit).toHaveClass("min-h-12", "text-base");
    expect(box).toHaveClass("min-h-12", "text-base");
    expect(box).not.toHaveClass("min-h-11");
  });
});
