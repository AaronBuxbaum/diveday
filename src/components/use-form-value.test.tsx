// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { useFormValue } from "./use-form-value";

afterEach(cleanup);

function Follower({ name }: { name: string }) {
  const anchor = useRef<HTMLInputElement>(null);
  const value = useFormValue(anchor, name);
  return (
    <>
      <input ref={anchor} aria-label="Anchor" />
      <output>{value ?? "none"}</output>
    </>
  );
}

it("reads the named input once mounted, and follows it as it changes", () => {
  render(
    <form>
      <input name="date" aria-label="Date" defaultValue="2026-10-03" />
      <Follower name="date" />
    </form>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("2026-10-03");
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-10-04" } });
  expect(screen.getByRole("status")).toHaveTextContent("2026-10-04");
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "" } });
  expect(screen.getByRole("status")).toHaveTextContent("none");
});

it("is null for a name the form does not have", () => {
  render(
    <form>
      <Follower name="startTime" />
    </form>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("none");
});
