// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aResizeObserver, computedStyle } from "@/test/browser-doubles";
import { instance } from "@/test/narrow";
import { FilterChipsScroller } from "./FilterChipsScroller";

const VIEW = 300;
const CHIP = 100;
let content = 600;
let direction = "ltr";
let resize: () => void = () => {};
const disconnect = vi.fn();

beforeEach(() => {
  content = 600;
  direction = "ltr";
  disconnect.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], aResizeObserver());
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(() => content);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VIEW);
  vi.spyOn(window, "getComputedStyle").mockImplementation(() => computedStyle({ direction }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const index = this.getAttribute("data-index");
    if (index === null) return new DOMRect(0, 0, VIEW, 44);
    const scrolled = this.parentElement?.scrollLeft ?? 0;
    return new DOMRect(Number(index) * CHIP - scrolled, 0, CHIP, 44);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Row({ active }: { active: number }) {
  return (
    <FilterChipsScroller activeKey={String(active)} className="row">
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <a key={index} href="#view" data-index={index} aria-current={index === active || undefined}>
          View {index}
        </a>
      ))}
    </FilterChipsScroller>
  );
}

const row = (container: HTMLElement) => instance(container.querySelector(".row"), HTMLDivElement);
const edges = (container: HTMLElement) =>
  [...container.querySelectorAll("span[aria-hidden]")].map((edge) =>
    edge.classList.contains("-start-4") ? "before" : "more",
  );

describe("FilterChipsScroller", () => {
  it("scrolls the current chip on screen, without moving the page", () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(<Row active={4} />);
    expect(row(container).scrollLeft).toBe(400);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("leaves a row alone when the current chip is already showing", () => {
    const { container } = render(<Row active={1} />);
    expect(row(container).scrollLeft).toBe(0);
  });

  it("scrolls again when the current view changes", () => {
    const { container, rerender } = render(<Row active={0} />);
    rerender(<Row active={5} />);
    expect(row(container).scrollLeft).toBe(500);
  });

  it("shows which edges have chips past them as the row scrolls", () => {
    const { container } = render(<Row active={0} />);
    expect(edges(container)).toEqual(["more"]);
    row(container).scrollLeft = 150;
    fireEvent.scroll(row(container));
    expect(edges(container)).toEqual(["before", "more"]);
    row(container).scrollLeft = 300;
    fireEvent.scroll(row(container));
    expect(edges(container)).toEqual(["before"]);
  });

  it("draws no edge when everything fits, or right to left", () => {
    content = VIEW;
    expect(edges(render(<Row active={0} />).container)).toEqual([]);
    cleanup();
    content = 600;
    direction = "rtl";
    expect(edges(render(<Row active={0} />).container)).toEqual([]);
  });

  it("scrolls once when a row narrows into overflow, never on a later resize", () => {
    content = VIEW;
    const { container } = render(<Row active={3} />);
    content = 800;
    act(() => resize());
    expect(row(container).scrollLeft).toBe(300);
    expect(edges(container)).toContain("more");
    row(container).scrollLeft = 0;
    act(() => resize());
    expect(row(container).scrollLeft).toBe(0);
  });

  it("stops watching when it goes", () => {
    const { unmount } = render(<Row active={0} />);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });
});
