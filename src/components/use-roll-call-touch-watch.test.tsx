// @vitest-environment jsdom
import { fireEvent, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { wasMultiTouch } from "./roll-call-touch-guard";
import { useRollCallTouchWatch } from "./use-roll-call-touch-watch";

it("counts two fingers once a control is on screen", () => {
  renderHook(() => useRollCallTouchWatch());
  fireEvent.pointerDown(document, { pointerId: 1, pointerType: "touch" });
  expect(wasMultiTouch()).toBe(false);
  fireEvent.pointerDown(document, { pointerId: 2, pointerType: "touch" });
  expect(wasMultiTouch()).toBe(true);
});
