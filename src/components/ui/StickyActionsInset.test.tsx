// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aResizeObserver } from "@/test/browser-doubles";
import { StickyActionsInset } from "./StickyActionsInset";

let height = 64;
let resize: () => void = () => {};
const observed: Element[] = [];
const disconnect = vi.fn();

const inset = () => document.documentElement.style.getPropertyValue("--sticky-actions-h");

beforeEach(() => {
  height = 64;
  observed.length = 0;
  disconnect.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], aResizeObserver());
      }
      observe(element: Element) {
        observed.push(element);
      }
      disconnect = disconnect;
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, 0, 300, this.getAttribute("data-testid") === "bar" ? height : 0);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bar = () => (
  <div data-testid="bar">
    <StickyActionsInset />
  </div>
);

describe("StickyActionsInset", () => {
  it("writes its bar's height, and again when the bar wraps", () => {
    const { getByTestId } = render(bar());
    expect(inset()).toBe("64px");
    expect(observed).toEqual([getByTestId("bar")]);
    height = 112;
    act(() => resize());
    expect(inset()).toBe("112px");
  });

  it("takes the inset away with the bar", () => {
    const { unmount } = render(bar());
    unmount();
    expect(inset()).toBe("");
    expect(disconnect).toHaveBeenCalled();
  });

  it("adds nothing a flex bar would space", () => {
    const { getByTestId } = render(bar());
    expect(getByTestId("bar").firstElementChild).not.toBeVisible();
  });

  it("still writes the height where nothing can observe a resize", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    render(bar());
    expect(inset()).toBe("64px");
  });
});
