// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLL_CALL_PANEL_ATTRIBUTE } from "@/components/RollCallTouchCue";
import { PanelHeight } from "./PanelHeight";

type Entries = Array<Partial<ResizeObserverEntry>>;

interface StubRecord {
  callback: (entries: Entries) => void;
  observed: Array<{ target: Element; options?: ResizeObserverOptions }>;
  disconnected: boolean;
}

let observers: StubRecord[] = [];

class StubResizeObserver {
  private readonly record: StubRecord;
  constructor(callback: (entries: Entries) => void) {
    this.record = { callback, observed: [], disconnected: false };
    observers.push(this.record);
  }
  observe(target: Element, options?: ResizeObserverOptions) {
    this.record.observed.push({ target, options });
  }
  unobserve() {}
  disconnect() {
    this.record.disconnected = true;
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty("font-size");
  observers = [];
});

function renderInColumn() {
  return render(
    <div data-testid="column">
      <PanelHeight labelledBy="progress-heading" className="sticky top-(--chrome-h)">
        <h2 id="progress-heading">After dive 1</h2>
      </PanelHeight>
    </div>,
  );
}

describe("the pinned count card", () => {
  it("renders the card itself, with no wrapper between it and the column", () => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    renderInColumn();
    const card = screen.getByRole("region", { name: "After dive 1" });
    // A wrapper would bound `sticky` to itself and un-pin the card a few rows
    // down (`SummaryPanel`, and e2e/manifest.spec.ts's pinned-panel test).
    expect(card.parentElement).toBe(screen.getByTestId("column"));
    expect(card).toHaveClass("sticky", "top-(--chrome-h)");
  });

  it("lets an oversized large-text panel flow without covering targets or hiding counts", () => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    vi.stubGlobal("innerHeight", 844);
    document.documentElement.style.fontSize = "49.882px";
    renderInColumn();
    const card = screen.getByRole("region", { name: "After dive 1" });
    const [observer] = observers;
    const contentHeight = vi.spyOn(card, "scrollHeight", "get").mockReturnValue(1449);
    observer.callback([{ borderBoxSize: [{ blockSize: 1449, inlineSize: 390 }] }]);
    expect(card.style.position).toBe("static");
    expect(card.style.maxHeight).toBe("");
    expect(card.style.overflowY).toBe("");
    expect(card).not.toHaveAttribute("tabindex");
    for (const blockSize of [1449, 1449, 1449]) {
      observer.callback([{ borderBoxSize: [{ blockSize, inlineSize: 390 }] }]);
      expect(card.style.position).toBe("static");
    }
    expect(card).toHaveTextContent("After dive 1");
    contentHeight.mockReturnValue(300);
    observer.callback([{ borderBoxSize: [{ blockSize: 300, inlineSize: 390 }] }]);
    expect(card.style.position).toBe("");
  });

  it.each([
    { root: 16, viewport: 400, height: 300, top: 56, expanded: 600 },
    { root: 32, viewport: 844, height: 650, top: 112, expanded: 1200 },
  ])(
    "budgets sticky chrome at a $root px root and restores pinning when it fits",
    ({ root, viewport, height, top, expanded }) => {
      vi.stubGlobal("ResizeObserver", StubResizeObserver);
      vi.stubGlobal("innerHeight", viewport);
      document.documentElement.style.fontSize = `${root}px`;
      renderInColumn();
      const card = screen.getByRole("region", { name: "After dive 1" });
      card.style.top = `${top}px`;
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 686, height));
      vi.spyOn(card, "scrollHeight", "get").mockReturnValue(height);
      const [observer] = observers;
      for (let measurement = 0; measurement < 3; measurement++) {
        observer.callback([{ borderBoxSize: [{ blockSize: height, inlineSize: 686 }] }]);
        expect(card.style.position).toBe("static");
      }
      vi.stubGlobal("innerHeight", expanded);
      window.dispatchEvent(new Event("resize"));
      expect(card.style.position).toBe("");
    },
  );

  it("responds to a reduced visual viewport with the ordinary 16px root", () => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    vi.stubGlobal("innerHeight", 844);
    const viewport = Object.assign(new EventTarget(), { height: 400 });
    vi.stubGlobal("visualViewport", viewport);
    renderInColumn();
    const card = screen.getByRole("region", { name: "After dive 1" });
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 426));
    vi.spyOn(card, "scrollHeight", "get").mockReturnValue(426);
    const [observer] = observers;
    observer.callback([{ borderBoxSize: [{ blockSize: 426, inlineSize: 390 }] }]);
    expect(card.style.position).toBe("static");
    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    expect(card.style.position).toBe("");
  });

  it("stops measuring when the card goes", () => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    const { unmount } = renderInColumn();
    unmount();
    expect(observers[0]?.disconnected).toBe(true);
  });

  it("still draws where the browser has no ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    renderInColumn();
    expect(screen.getByRole("region", { name: "After dive 1" })).toBeInTheDocument();
  });

  it("wears the mark the touch cue's line sits under (issue #2328)", () => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    renderInColumn();
    expect(screen.getByRole("region", { name: "After dive 1" })).toHaveAttribute(
      ROLL_CALL_PANEL_ATTRIBUTE,
    );
  });
});
