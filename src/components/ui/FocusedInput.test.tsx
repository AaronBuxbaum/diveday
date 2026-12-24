// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FocusedInput } from "./FocusedInput";

afterEach(cleanup);

it("puts the cursor in the field as it appears, and leaves it there on a later render", () => {
  const { rerender } = render(<FocusedInput aria-label="Reason" />);
  const field = screen.getByRole("textbox", { name: "Reason" });
  expect(field).toHaveFocus();
  field.blur();
  rerender(<FocusedInput aria-label="Reason" className="wide" />);
  expect(field).not.toHaveFocus();
});
