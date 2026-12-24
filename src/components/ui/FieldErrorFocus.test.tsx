// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldErrorFocus } from "./FieldErrorFocus";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Form({ field, scope }: { field?: string; scope?: string }) {
  return (
    <>
      <input aria-label="Outside" aria-invalid="true" />
      <form id="crew">
        <input aria-label="Name" />
        <input aria-label="Email" id="email" aria-invalid="true" />
        <input aria-label="Phone" aria-invalid="true" />
        <div id="days" data-testid="days" />
      </form>
      <FieldErrorFocus field={field} scope={scope} />
    </>
  );
}

const named = (name: string) => screen.getByRole("textbox", { name });

describe("FieldErrorFocus", () => {
  it("focuses and scrolls to the first invalid field in its scope", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<Form scope="crew" />);
    expect(named("Email")).toHaveFocus();
    expect(scroll.mock.contexts).toEqual([named("Email")]);
  });

  it("takes the first invalid field on the page when unscoped", () => {
    render(<Form />);
    expect(named("Outside")).toHaveFocus();
  });

  it("prefers the named field, and gives a plain container a tab stop to hold focus", () => {
    render(<Form field="days" />);
    expect(screen.getByTestId("days")).toHaveFocus();
    expect(screen.getByTestId("days")).toHaveAttribute("tabindex", "-1");
  });

  it("leaves a real control's tab order alone", () => {
    render(<Form field="email" />);
    expect(named("Email")).not.toHaveAttribute("tabindex");
  });

  it("rings the field, then lets the ring go", () => {
    render(<Form field="email" />);
    expect(named("Email")).toHaveClass("ring-danger");
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(named("Email")).not.toHaveClass("ring-danger");
  });

  it("does nothing when the scope or the field is not there", () => {
    render(<Form scope="missing" />);
    expect(document.body).toHaveFocus();
    cleanup();
    render(<Form field="missing" />);
    expect(document.body).toHaveFocus();
  });
});
