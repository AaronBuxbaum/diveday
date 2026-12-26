// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useDocumentFlag } from "./use-document-flag";

afterEach(cleanup);

it("flags the document only while it is on, and never after it leaves", () => {
  const flag = () => document.documentElement.getAttribute("data-page-settled");
  const { rerender, unmount } = renderHook(({ on }) => useDocumentFlag("pageSettled", on), {
    initialProps: { on: false },
  });
  expect(flag()).toBeNull();
  rerender({ on: true });
  expect(flag()).toBe("");
  rerender({ on: false });
  expect(flag()).toBeNull();
  rerender({ on: true });
  unmount();
  expect(flag()).toBeNull();
});
