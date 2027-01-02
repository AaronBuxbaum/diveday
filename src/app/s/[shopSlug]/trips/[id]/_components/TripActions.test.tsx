// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TripActions } from "./TripActions";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function noShareSheet(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

it("says the link is copied for four seconds, then offers the share again", async () => {
  vi.useFakeTimers();
  noShareSheet(() => Promise.resolve());
  render(<TripActions calendarUrl="/c.ics" shareUrl="https://x.test/t" />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "shareWithBuddy" }));
  });
  expect(screen.getByRole("button", { name: "linkCopied" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(3999));
  expect(screen.getByRole("button", { name: "linkCopied" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("button", { name: "shareWithBuddy" })).toBeTruthy();
});

it("says the copy failed, then goes back", async () => {
  vi.useFakeTimers();
  noShareSheet(() => Promise.reject(new Error("denied")));
  render(<TripActions calendarUrl="/c.ics" shareUrl="https://x.test/t" />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "shareWithBuddy" }));
  });
  expect(screen.getByRole("button", { name: "linkCopyFailed" })).toBeTruthy();
  await act(() => vi.advanceTimersByTime(4000));
  expect(screen.getByRole("button", { name: "shareWithBuddy" })).toBeTruthy();
});
