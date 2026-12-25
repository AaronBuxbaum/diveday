// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useMountedRef } from "./use-mounted-ref";

it("is true while the component is on the page, and false once it has left", () => {
  const { result, unmount } = renderHook(() => useMountedRef());
  const mounted = result.current;
  expect(mounted.current).toBe(true);
  unmount();
  expect(mounted.current).toBe(false);
});
