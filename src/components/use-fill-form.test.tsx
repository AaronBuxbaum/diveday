// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFillForm } from "./use-fill-form";

afterEach(cleanup);

function Form({
  fields,
  edited = false,
  onFilled,
}: {
  fields: Record<string, string> | null;
  edited?: boolean;
  onFilled: () => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  useFillForm({ anchor, fields, unless: () => edited, onFilled });
  return (
    <form>
      <span ref={anchor} />
      <input name="title" aria-label="Title" defaultValue="" />
    </form>
  );
}

it("fills the form around its anchor once, when the fields arrive", () => {
  const onFilled = vi.fn();
  const view = render(<Form fields={null} onFilled={onFilled} />);
  expect(screen.getByLabelText("Title")).toHaveValue("");
  expect(onFilled).not.toHaveBeenCalled();

  const fields = { title: "Two-Tank Reef" };
  view.rerender(<Form fields={fields} onFilled={onFilled} />);
  view.rerender(<Form fields={fields} onFilled={onFilled} />);
  expect(screen.getByLabelText("Title")).toHaveValue("Two-Tank Reef");
  expect(onFilled).toHaveBeenCalledTimes(1);
});

it("leaves a form alone that may not be filled", () => {
  const onFilled = vi.fn();
  render(<Form fields={{ title: "Two-Tank Reef" }} edited onFilled={onFilled} />);
  expect(screen.getByLabelText("Title")).toHaveValue("");
  expect(onFilled).not.toHaveBeenCalled();
});
