// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldErrorFocus } from "./FieldErrorFocus";
import { EDITOR_REVEAL_EVENT } from "./reveal-event";

afterEach(cleanup);

describe("EDITOR_REVEAL_EVENT", () => {
  it("reaches a folded ancestor before the focus moves, so it can open first", () => {
    const heard: boolean[] = [];
    const listen = (event: Event) => {
      heard.push(event.target === document.activeElement);
    };
    document.body.addEventListener(EDITOR_REVEAL_EVENT, listen);
    render(
      <section>
        <input aria-label="Price" id="price" />
        <FieldErrorFocus field="price" />
      </section>,
    );
    document.body.removeEventListener(EDITOR_REVEAL_EVENT, listen);
    expect(heard).toEqual([false]);
    expect(screen.getByRole("textbox", { name: "Price" })).toHaveFocus();
  });
});
