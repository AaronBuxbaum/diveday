// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { useFormReading } from "./use-form-reading";

afterEach(cleanup);

function Doubled({ by = 2 }: { by?: number }) {
  const anchor = useRef<HTMLParagraphElement>(null);
  const doubled = useFormReading(anchor, (data) => Number(data.get("seats")) * by);
  return <p ref={anchor}>{doubled === null ? "no form" : `reads ${doubled}`}</p>;
}

it("reads the form as drawn, after each edit, and again when the question changes", () => {
  const form = (by: number) => (
    <form>
      <input name="seats" aria-label="Seats" defaultValue="3" />
      <Doubled by={by} />
    </form>
  );
  const { rerender } = render(form(2));
  expect(screen.getByText("reads 6")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Seats"), { target: { value: "5" } });
  expect(screen.getByText("reads 10")).toBeInTheDocument();
  rerender(form(3));
  expect(screen.getByText("reads 15")).toBeInTheDocument();
});

it("answers null outside a form", () => {
  render(<Doubled />);
  expect(screen.getByText("no form")).toBeInTheDocument();
});
