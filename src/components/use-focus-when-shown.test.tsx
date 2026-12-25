// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFocusWhenShown } from "./use-focus-when-shown";

const scrollIntoView = vi.fn();
beforeEach(() => {
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterEach(cleanup);

const undo = vi.fn();
function Sheet({ shown, label = "Reason" }: { shown: boolean; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusWhenShown({
    shown,
    region: () => ref.current,
    control: "input:not([type=hidden])",
    block: "nearest",
    onSettled: () => undo,
  });
  return (
    <div ref={ref} hidden={!shown}>
      <input type="hidden" />
      <input aria-label={label} />
    </div>
  );
}

it("moves the page and the cursor each time it is shown, and not on a later render", () => {
  undo.mockReset();
  const { rerender } = render(<Sheet shown={false} />);
  expect(scrollIntoView).not.toHaveBeenCalled();
  rerender(<Sheet shown />);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  expect(screen.getByLabelText("Reason")).toHaveFocus();
  rerender(<Sheet shown label="Why" />);
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(undo).not.toHaveBeenCalled();
  rerender(<Sheet shown={false} />);
  expect(undo).toHaveBeenCalledTimes(1);
  rerender(<Sheet shown />);
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
});
