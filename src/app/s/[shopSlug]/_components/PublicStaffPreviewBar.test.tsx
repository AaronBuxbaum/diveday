// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { navigateTo } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { PublicStaffPreviewBar } from "./PublicStaffPreviewBar";

beforeEach(() => navigateTo("/s/blue-mantis"));
afterEach(cleanup);
const bar = (
  <StaffIntlProvider
    locale="en-US"
    timeZone="America/New_York"
    namespaces={["shared.publicPreview", "trips.publicPreview"]}
  >
    <PublicStaffPreviewBar shopSlug="blue-mantis" />
  </StaffIntlProvider>
);
describe("the authorized public preview return door", () => {
  it("hydrates streamed schedule chrome after navigation to a trip without replacing its markup", async () => {
    navigateTo("/s/blue-mantis");
    const container = document.createElement("div");
    container.innerHTML = renderToString(bar);
    document.body.append(container);
    navigateTo("/s/blue-mantis/trips/selected-trip");
    const errors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, bar, {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      expect(errors).toEqual([]);
      expect(screen.getByRole("link", { name: "Manage this trip" })).toHaveAttribute(
        "href",
        "/shop/blue-mantis/trips/selected-trip",
      );
    } finally {
      await act(async () => root?.unmount());
      container.remove();
    }
  });

  it("offers one direct trip return and follows client navigation back to the board", () => {
    navigateTo("/s/blue-mantis/trips/selected-trip");
    const view = renderStaff(<PublicStaffPreviewBar shopSlug="blue-mantis" />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Manage this trip" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/trips/selected-trip",
    );
    expect(screen.queryByRole("link", { name: "Open the board" })).toBeNull();
    navigateTo("/s/blue-mantis/courses");
    view.rerender(<PublicStaffPreviewBar shopSlug="blue-mantis" />);
    expect(screen.getByRole("link", { name: "Open the board" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/schedule/board",
    );
  });
  it.each(["/s/other-shop/trips/id", "/s/blue-mantis/trips/id/other", "/s/blue-mantis"])(
    "keeps the known shop board for non-trip route %s",
    (pathname) => {
      navigateTo(pathname);
      renderStaff(<PublicStaffPreviewBar shopSlug="blue-mantis" />);
      expect(screen.getByRole("link")).toHaveAttribute("href", "/shop/blue-mantis/schedule/board");
    },
  );
});
