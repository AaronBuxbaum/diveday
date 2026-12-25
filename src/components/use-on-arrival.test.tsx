// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useOnArrival } from "./use-on-arrival";

it("runs once on arrival, and not again for a later render", () => {
  const first = vi.fn();
  const later = vi.fn();
  const { rerender } = renderHook(({ run }) => useOnArrival(run), { initialProps: { run: first } });
  expect(first).toHaveBeenCalledTimes(1);
  rerender({ run: later });
  expect(first).toHaveBeenCalledTimes(1);
  expect(later).not.toHaveBeenCalled();
});
