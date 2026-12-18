// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useOpenFloor } from "./use-open-floor";

it("starts at the floor, opens when it rises, and is not closed by it falling", () => {
  const { result, rerender } = renderHook(({ floor }) => useOpenFloor(floor), {
    initialProps: { floor: false },
  });
  expect(result.current[0]).toBe(false);
  rerender({ floor: true });
  expect(result.current[0]).toBe(true);
  rerender({ floor: false });
  expect(result.current[0]).toBe(true);
});

it("lets the reader close it, and a later rise open it again", () => {
  const { result, rerender } = renderHook(({ floor }) => useOpenFloor(floor), {
    initialProps: { floor: true },
  });
  act(() => result.current[1](false));
  expect(result.current[0]).toBe(false);
  rerender({ floor: false });
  rerender({ floor: true });
  expect(result.current[0]).toBe(true);
});
