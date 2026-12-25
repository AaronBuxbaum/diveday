// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { useFocusWhen } from "./use-focus-when";

afterEach(cleanup);

function Field({ reason }: { reason: unknown }) {
  const target = useRef<HTMLInputElement>(null);
  useFocusWhen(target, reason);
  return <input ref={target} />;
}

it("focuses for each new reason, and leaves focus alone without one", () => {
  const { rerender } = render(<Field reason={null} />);
  const field = screen.getByRole("textbox");
  expect(field).not.toHaveFocus();
  const answer = {};
  rerender(<Field reason={answer} />);
  expect(field).toHaveFocus();
  field.blur();
  rerender(<Field reason={answer} />);
  expect(field).not.toHaveFocus();
  rerender(<Field reason={{}} />);
  expect(field).toHaveFocus();
});
