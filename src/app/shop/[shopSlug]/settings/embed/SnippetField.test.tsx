// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SnippetField } from "./SnippetField";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

const props = {
  label: "Snippet",
  rows: 3 as const,
  snippet: "<script></script>",
  copyLabel: "Copy",
  copiedLabel: "Copied",
  failedLabel: "Copy failed",
};

it("says Copied for four seconds, restarting on a second copy", async () => {
  vi.useFakeTimers();
  setClipboard(() => Promise.resolve());
  render(<SnippetField {...props} />);
  const copy = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
  await copy();
  expect(screen.getByText("Copied")).toBeTruthy();
  await act(() => vi.advanceTimersByTime(3000));
  await copy();
  await act(() => vi.advanceTimersByTime(3999));
  expect(screen.getByText("Copied")).toBeTruthy();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText("Copy")).toBeTruthy();
});

it("says the copy failed, then goes back to its word", async () => {
  vi.useFakeTimers();
  setClipboard(() => Promise.reject(new Error("denied")));
  render(<SnippetField {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button"));
  });
  expect(screen.getByText("Copy failed")).toBeTruthy();
  await act(() => vi.advanceTimersByTime(4000));
  expect(screen.getByText("Copy")).toBeTruthy();
});

it("clears its pending return when it unmounts", async () => {
  vi.useFakeTimers();
  setClipboard(() => Promise.resolve());
  const { unmount } = render(<SnippetField {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button"));
  });
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
