// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BuddyShareButton } from "./BuddyShareButton";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const props = {
  url: "https://x.test/s/blue-mantis",
  action: "Share",
  copied: "Link copied",
  copyFailed: "Copy failed",
};

function noShareSheet(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

it("says the link is copied for four seconds, then goes back", async () => {
  vi.useFakeTimers();
  noShareSheet(() => Promise.resolve());
  render(<BuddyShareButton {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button"));
  });
  expect(screen.getByRole("button", { name: "Link copied" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(3999));
  expect(screen.getByRole("button", { name: "Link copied" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
});

it("says the copy failed, then goes back", async () => {
  vi.useFakeTimers();
  noShareSheet(() => Promise.reject(new Error("denied")));
  render(<BuddyShareButton {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button"));
  });
  expect(screen.getByRole("button", { name: "Copy failed" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(4000));
  expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
});
