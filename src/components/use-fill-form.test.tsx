// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useFillForm } from "./use-fill-form";

function Rows({ rows, fields }: { rows: string[]; fields: Record<string, string> | null }) {
  const anchor = useRef<HTMLDivElement>(null);
  useFillForm(anchor, fields);
  return (
    <form>
      <div ref={anchor}>
        {rows.map((name) => (
          <input key={name} name={name} aria-label={name} />
        ))}
      </div>
    </form>
  );
}

afterEach(cleanup);

describe("useFillForm", () => {
  it("fills rows that arrived in the same render as their values", () => {
    const { rerender } = render(<Rows rows={[]} fields={null} />);
    rerender(<Rows rows={["one", "two"]} fields={{ one: "Mia", two: "Leo" }} />);
    expect(screen.getByLabelText("one")).toHaveValue("Mia");
    expect(screen.getByLabelText("two")).toHaveValue("Leo");
  });

  it("leaves later typing alone until it is handed new values", () => {
    const fields = { one: "Mia" };
    const { rerender } = render(<Rows rows={["one"]} fields={fields} />);
    fireEvent.change(screen.getByLabelText("one"), { target: { value: "Mia Lopez" } });
    rerender(<Rows rows={["one", "two"]} fields={fields} />);
    expect(screen.getByLabelText("one")).toHaveValue("Mia Lopez");
  });
});
