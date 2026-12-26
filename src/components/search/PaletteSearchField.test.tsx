// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { PaletteSearchField } from "./PaletteSearchField";

afterEach(cleanup);

describe("the palette's search field", () => {
  it("is typed into at 16px, which also keeps iOS from zooming the page on focus", () => {
    render(
      <PaletteSearchField
        inputRef={createRef<HTMLInputElement>()}
        pending={false}
        listId="results"
        activeId={undefined}
        copy={{ comboboxAriaLabel: "Search", placeholder: "Search", close: "Close" }}
        query=""
        onQueryChange={() => {}}
        onKeyDown={() => {}}
        onClose={() => {}}
      />,
    );

    const field = screen.getByRole("combobox");
    expect(field).toHaveClass("text-base");
    expect(field).not.toHaveClass("text-sm");
  });
});
