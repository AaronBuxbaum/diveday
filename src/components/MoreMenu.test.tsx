// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigateTo } from "@/test/client-navigation";
import { serverMarkup, wake } from "@/test/server-markup";
import { MoreMenu } from "./MoreMenu";
import { TapButton } from "./ui/TapButton";

beforeEach(() => navigateTo("/shop/blue-mantis"));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function panelLeftAt(left: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const x = this.hasAttribute("data-more-menu-panel") ? left : 0;
    return {
      top: 0,
      bottom: 0,
      height: 0,
      left: x,
      right: x + 224,
      width: 224,
      x,
      y: 0,
      toJSON: () => ({}),
    };
  });
}

function menu() {
  render(
    <MoreMenu label="More">
      <a href="/print">Print</a>
    </MoreMenu>,
  );
  return screen.getByRole("button", { name: "More" });
}

describe("MoreMenu", () => {
  it("closes the staff menu when the pathname changes", async () => {
    navigateTo("/shop/blue-mantis");
    const view = render(
      <MoreMenu label="More">
        <a href="/print">Print</a>
      </MoreMenu>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("link", { name: "Print" })).toBeVisible();
    navigateTo("/shop/blue-mantis/divers");
    view.rerender(
      <MoreMenu label="More">
        <a href="/print">Print</a>
      </MoreMenu>,
    );
    expect(screen.queryByRole("link", { name: "Print" })).toBeNull();
  });

  it("closes when one of its links is followed on the same path", async () => {
    const user = userEvent.setup();
    render(
      <MoreMenu label="More">
        <a href="?add=1">Add a guest</a>
      </MoreMenu>,
    );
    const trigger = screen.getByRole("button", { name: "More" });
    await user.click(trigger);
    await user.click(screen.getByRole("link", { name: "Add a guest" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("opens on its trigger, first row focused, and closes on a second tap", async () => {
    const user = userEvent.setup();
    const trigger = menu();
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Print" })).toHaveFocus();
    await user.click(trigger);
    expect(screen.queryByRole("link", { name: "Print" })).toBeNull();
  });

  it("hangs from the trigger's end edge while that keeps it on screen", async () => {
    panelLeftAt(40);
    const user = userEvent.setup();
    await user.click(menu());
    const panel = document.querySelector("[data-more-menu-panel]");
    expect(panel?.className).toContain("end-0");
    expect(panel?.className).not.toContain("start-0");
  });

  it("hangs from the start edge when the end edge would push it off the left (a phone header)", async () => {
    panelLeftAt(-120);
    const user = userEvent.setup();
    await user.click(menu());
    const panel = document.querySelector("[data-more-menu-panel]");
    expect(panel?.className).toContain("start-0");
  });
});

it("waits for the page's code, then opens with focus on its first row", async () => {
  const ui = (
    <MoreMenu label="More">
      <TapButton>Export</TapButton>
    </MoreMenu>
  );
  const page = serverMarkup(ui);
  const trigger = within(page).getByRole("button", { name: "More" });
  expect(trigger).toBeDisabled();
  await wake(page, ui);
  await userEvent.click(trigger);
  expect(within(page).getByRole("button", { name: "Export" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});
