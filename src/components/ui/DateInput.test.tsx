// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { DateInput } from "./DateInput";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const box = () => instance(screen.getByLabelText("Day"), HTMLInputElement);

describe("DateInput", () => {
  it("marks the box empty until it holds a value", () => {
    render(<DateInput aria-label="Day" type="date" />);
    expect(box()).toHaveAttribute("data-empty");
    fireEvent.input(box(), { target: { value: "2026-03-04" } });
    expect(box()).not.toHaveAttribute("data-empty");
    fireEvent.input(box(), { target: { value: "" } });
    expect(box()).toHaveAttribute("data-empty");
  });

  it("follows a controlled value", () => {
    const { rerender } = render(<DateInput aria-label="Day" type="date" value="" readOnly />);
    expect(box()).toHaveAttribute("data-empty");
    rerender(<DateInput aria-label="Day" type="date" value="2026-03-04" readOnly />);
    expect(box()).not.toHaveAttribute("data-empty");
  });

  it("does not call a half-typed box empty", () => {
    const onBlur = vi.fn();
    render(<DateInput aria-label="Day" type="date" onBlur={onBlur} />);
    Object.defineProperty(box(), "validity", { value: { badInput: true } });
    fireEvent.blur(box());
    expect(box()).not.toHaveAttribute("data-empty");
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("re-reads the box after its form is reset, which fires no input event", () => {
    vi.useFakeTimers();
    render(
      <form aria-label="Trip">
        <DateInput aria-label="Day" type="date" />
      </form>,
    );
    fireEvent.input(box(), { target: { value: "2026-03-04" } });
    act(() => {
      instance(screen.getByRole("form"), HTMLFormElement).reset();
      vi.runAllTimers();
    });
    expect(box()).toHaveAttribute("data-empty");
  });

  it("marks a box the browser drew as plain text", () => {
    render(<DateInput aria-label="Day" type="unsupported-month" />);
    expect(box()).toHaveAttribute("data-fallback");
    cleanup();
    render(<DateInput aria-label="Day" type="date" />);
    expect(box()).not.toHaveAttribute("data-fallback");
  });

  it("hands the caller's ref the box once, not on every render", () => {
    const ref = vi.fn();
    const { rerender } = render(<DateInput aria-label="Day" type="date" ref={ref} />);
    rerender(<DateInput aria-label="Day" type="date" ref={ref} />);
    expect(ref).toHaveBeenCalledTimes(1);
    expect(ref).toHaveBeenCalledWith(box());
  });
});
