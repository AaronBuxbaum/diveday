// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRowOverflow } from "./use-row-overflow";

let rowWidth = 0;
let restWidth = 0;
let remeasure = () => {};
beforeEach(() => {
  rowWidth = 600;
  restWidth = 500;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => rowWidth);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => restWidth);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        remeasure = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Row({ unfolded = false }: { unfolded?: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const lead = useRef<HTMLDivElement>(null);
  const rest = useRef<HTMLDivElement>(null);
  const overflow = useRowOverflow({ row, lead, rest, unfolded });
  return (
    <div ref={row}>
      <div ref={lead} />
      <div ref={rest}>{overflow ? "folded" : "fits"}</div>
    </div>
  );
}

it("fits at the exact width, and overflows one pixel under it", () => {
  render(<Row />);
  expect(screen.getByText("fits")).toBeInTheDocument();
  rowWidth = 599;
  act(remeasure);
  expect(screen.getByText("folded")).toBeInTheDocument();
});

it("keeps the natural width while the rest is laid out as a menu", () => {
  rowWidth = 599;
  const { rerender } = render(<Row />);
  restWidth = 80;
  rerender(<Row unfolded />);
  expect(screen.getByText("folded")).toBeInTheDocument();
  rowWidth = 600;
  act(remeasure);
  expect(screen.getByText("fits")).toBeInTheDocument();
});
