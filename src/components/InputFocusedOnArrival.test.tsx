// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { InputFocusedOnArrival } from "./InputFocusedOnArrival";

afterEach(cleanup);

it("is ready to be typed into when its step arrives", () => {
  render(<InputFocusedOnArrival aria-label="Code" />);
  expect(screen.getByLabelText("Code")).toHaveFocus();
});

it("leaves a reader who is already in another field where they are", () => {
  const { rerender } = render(<input aria-label="Email" />);
  screen.getByLabelText("Email").focus();
  rerender(
    <>
      <input aria-label="Email" />
      <InputFocusedOnArrival aria-label="Code" />
    </>,
  );
  expect(screen.getByLabelText("Code")).not.toHaveFocus();
});
