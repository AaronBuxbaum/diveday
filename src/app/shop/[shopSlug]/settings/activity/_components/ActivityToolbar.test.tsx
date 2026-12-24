// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { ActivityToolbar } from "./ActivityToolbar";

const staff = staffTranslator("en-US");

beforeEach(() => navigateTo("/shop/blue-mantis/settings/activity"));

afterEach(cleanup);

function renderToolbar() {
  renderStaff(
    <ActivityToolbar
      personId=""
      kind=""
      from=""
      to=""
      people={[]}
      kinds={[]}
      countLabel="84 entries"
      activeRange=""
    />,
  );
}

describe("the activity log's toolbar", () => {
  // Issue #2314: two identical date boxes, told apart only by a screen reader.
  it("names each date box with a caption a sighted staffer can read", () => {
    renderToolbar();
    for (const name of ["From", "To"]) {
      const box = screen.getByLabelText(name);
      expect(box).toHaveAttribute("type", "date");
      const caption = screen.getByText(name, { selector: "label" });
      expect(caption).not.toHaveClass("sr-only");
    }
  });

  it("keeps the selects' captions for the screen reader: each select states its own value", () => {
    renderToolbar();
    expect(screen.getByText("Who", { selector: "label" })).toHaveClass("sr-only");
    expect(screen.getByText(staff("activity.log.kindLabel"), { selector: "label" })).toHaveClass(
      "sr-only",
    );
  });
});
