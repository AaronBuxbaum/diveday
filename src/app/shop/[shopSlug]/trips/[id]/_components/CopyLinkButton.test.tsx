// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { rendersFlush } from "@/test/button-flush";
import { instance } from "@/test/narrow";
import { CopyLinkButton } from "./CopyLinkButton";

afterEach(cleanup);

const labels = { label: "Copy link", copiedLabel: "Copied", failedLabel: "Copy failed" };

/**
 * The trip's About panel opens its action row with this button, and its word sat 12px inside "THE
 * PLAN" and the rules under it.
 */
it("puts its word on the column when its row asks", () => {
  render(<CopyLinkButton path="/s/blue-mantis/trips/t1" flush {...labels} />);
  expect(rendersFlush(screen.getByRole("button", { name: "Copy link" }), "ghost", "sm")).toBe(true);
});

it("keeps its padding unless asked", () => {
  render(<CopyLinkButton path="/s/blue-mantis/trips/t1" {...labels} />);
  expect(rendersFlush(screen.getByRole("button", { name: "Copy link" }), "ghost", "sm")).toBe(
    false,
  );
});

/**
 * **A copy that cannot fail into "Select the link above"**: the button stands alone on its row, so
 * there is no link above to select.
 */
it("shows the link, selected, when the clipboard refuses", async () => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.reject(new Error("denied")) },
  });
  render(<CopyLinkButton path="/s/blue-mantis/trips/t1" {...labels} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  const field = await screen.findByRole("textbox", { name: "Copy failed" });
  expect(instance(field, HTMLInputElement).value).toBe(
    "http://localhost:3000/s/blue-mantis/trips/t1",
  );
  // Focus is set in a passive effect after the field commits, so wait for it.
  await waitFor(() => expect(document.activeElement).toBe(field));
});

it("says nothing more when the copy works", async () => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.resolve() },
  });
  render(<CopyLinkButton path="/s/blue-mantis/trips/t1" {...labels} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  expect(await screen.findByText("Copied")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("goes back to its word four seconds after a copy, and a failure stays put", async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.resolve() },
  });
  render(<CopyLinkButton path="/s/blue-mantis/trips/t1" {...labels} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  });
  expect(screen.getByText("Copied")).toBeTruthy();
  await act(() => vi.advanceTimersByTime(3999));
  expect(screen.getByText("Copied")).toBeTruthy();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText("Copy link")).toBeTruthy();
  vi.useRealTimers();
});

it("clears its pending return when it unmounts", async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.resolve() },
  });
  const { unmount } = render(<CopyLinkButton path="/s/blue-mantis/trips/t1" {...labels} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  });
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});
