// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDebouncedSave } from "./use-debounced-save";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("saves once, after the pause", () => {
  const save = vi.fn();
  const { result } = renderHook(() => useDebouncedSave(save, 500));
  result.current.saveSoon();
  vi.advanceTimersByTime(400);
  result.current.saveSoon();
  vi.advanceTimersByTime(499);
  expect(save).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(save).toHaveBeenCalledTimes(1);
});

it("saves at once in place of a pending save", () => {
  const save = vi.fn();
  const { result } = renderHook(() => useDebouncedSave(save, 500));
  result.current.saveSoon();
  result.current.saveNow();
  vi.advanceTimersByTime(1000);
  expect(save).toHaveBeenCalledTimes(1);
});

it("writes a pending save on the way out, and nothing when none is pending", () => {
  const save = vi.fn();
  const pending = renderHook(() => useDebouncedSave(save, 500));
  pending.result.current.saveSoon();
  pending.unmount();
  expect(save).toHaveBeenCalledTimes(1);
  renderHook(() => useDebouncedSave(save, 500)).unmount();
  expect(save).toHaveBeenCalledTimes(1);
});
