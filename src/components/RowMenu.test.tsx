// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverMarkup, wake } from "@/test/server-markup";
import { RowMenu } from "./RowMenu";
import { TapButton } from "./ui/TapButton";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

/** Puts the "⋯" at `triggerTop` in a 800px screen, with a 120px-tall list. */
function placeTrigger(triggerTop: number) {
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-row-menu") ? rect(0, 120) : rect(triggerTop, 32);
  });
}

describe("RowMenu", () => {
  it("focuses the first available action rather than a hidden form field", async () => {
    render(
      <RowMenu label="More">
        <form>
          <input type="hidden" name="done" value="true" />
          <button type="button">Mark done</button>
        </form>
      </RowMenu>,
    );
    const trigger = screen.getByRole("button", { name: "More" });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Mark done" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });
  it("opens downward when the list fits below the ⋯", async () => {
    placeTrigger(200);
    render(<RowMenu label="More">{<button type="button">Mark done</button>}</RowMenu>);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const panel = document.querySelector("[data-row-menu]");
    expect(panel).toHaveClass("top-full");
    expect(panel).not.toHaveClass("bottom-full");
  });

  it("opens upward when the list would run off the foot of the screen", async () => {
    placeTrigger(700);
    render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const panel = document.querySelector("[data-row-menu]");
    expect(panel).toHaveClass("bottom-full");
    expect(panel).not.toHaveClass("top-full");
  });

  it("keeps the phone tab bar's strip as off the screen", async () => {
    // 600 + 32 + 120 fits under 800, but not under 800 less a 64px tab bar.
    placeTrigger(600);
    document.documentElement.style.setProperty("--tabbar-h", "64px");
    try {
      render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
      await userEvent.click(screen.getByRole("button", { name: "More" }));
      expect(document.querySelector("[data-row-menu]")).toHaveClass("bottom-full");
    } finally {
      document.documentElement.style.removeProperty("--tabbar-h");
    }
  });

  it("repositions an open menu when the viewport changes to phone size", async () => {
    let screenHeight = 900;
    vi.spyOn(window, "innerHeight", "get").mockImplementation(() => screenHeight);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.hasAttribute("data-row-menu") ? rect(0, 120) : rect(700, 32);
    });
    render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const panel = document.querySelector("[data-row-menu]");
    expect(panel).toHaveClass("top-full");

    screenHeight = 844;
    document.documentElement.style.setProperty("--tabbar-h", "64px");
    try {
      await act(() => window.dispatchEvent(new Event("resize")));
      expect(panel).toHaveClass("bottom-full");
    } finally {
      document.documentElement.style.removeProperty("--tabbar-h");
    }
  });

  it("stays on the side it opened on while the page scrolls and the list still fits there", async () => {
    placeTrigger(700);
    render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const panel = document.querySelector("[data-row-menu]");
    expect(panel).toHaveClass("bottom-full");

    placeTrigger(300);
    await act(() => window.dispatchEvent(new Event("scroll")));
    expect(panel).toHaveClass("bottom-full");
  });

  it("moves below once scrolling would push an upward list under the top bar", async () => {
    placeTrigger(700);
    document.documentElement.style.scrollPaddingTop = "56px";
    try {
      render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
      await userEvent.click(screen.getByRole("button", { name: "More" }));
      const panel = document.querySelector("[data-row-menu]");

      placeTrigger(190);
      await act(() => window.dispatchEvent(new Event("scroll")));
      expect(panel).toHaveClass("top-full");
    } finally {
      document.documentElement.style.scrollPaddingTop = "";
    }
  });

  it("picks its side afresh each time it opens", async () => {
    placeTrigger(700);
    render(<RowMenu label="More">{<button type="button">Delete</button>}</RowMenu>);
    const trigger = screen.getByRole("button", { name: "More" });
    await userEvent.click(trigger);
    await userEvent.click(trigger);
    placeTrigger(300);
    await userEvent.click(trigger);
    expect(document.querySelector("[data-row-menu]")).toHaveClass("top-full");
  });

  it("a second tap on the ⋯ closes the list", async () => {
    placeTrigger(200);
    render(<RowMenu label="More">{<button type="button">Mark done</button>}</RowMenu>);
    const trigger = screen.getByRole("button", { name: "More" });
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector("[data-row-menu]")).toBeNull();
  });
});

it("repositions and bounds an editor that grows asynchronously near the phone bar", async () => {
  let resized = () => {};
  let height = 40;
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resized = () => callback([], this);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-row-menu") ? rect(0, height) : rect(600, 32);
  });
  document.documentElement.style.setProperty("--tabbar-h", "64px");
  try {
    render(
      <RowMenu label="Actions">
        <textarea aria-label="Draft" />
      </RowMenu>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));
    const panel = document.querySelector("[data-row-menu]");
    expect(panel).toHaveClass("top-full");
    height = 1000;
    act(() => resized());
    expect(panel).toHaveClass("bottom-full", "overflow-y-auto");
    expect(panel).toHaveStyle({ maxHeight: "576px" });
  } finally {
    globalThis.ResizeObserver = previous;
    document.documentElement.style.removeProperty("--tabbar-h");
  }
});

it("waits for the page's code, then opens with focus on its first act", async () => {
  const ui = (
    <RowMenu label="More">
      <TapButton>Mark done</TapButton>
    </RowMenu>
  );
  const page = serverMarkup(ui);
  const trigger = within(page).getByRole("button", { name: "More" });
  expect(trigger).toBeDisabled();
  await wake(page, ui);
  await userEvent.click(trigger);
  expect(within(page).getByRole("button", { name: "Mark done" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});

it("keeps focus for its first act when the server's page already has it open", async () => {
  const ui = (
    <RowMenu label="More" open>
      <TapButton>Mark done</TapButton>
      <textarea aria-label="Note" />
    </RowMenu>
  );
  const page = serverMarkup(ui);
  await wake(page, ui);
  expect(within(page).getByRole("button", { name: "Mark done" })).toHaveFocus();
});
