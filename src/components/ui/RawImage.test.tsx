// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { RawImage } from "./RawImage";

afterEach(cleanup);

it("draws the address as given, with its alternative text", () => {
  render(<RawImage src="data:image/png;base64,AA" alt="Shop logo" width={40} />);
  const image = screen.getByRole("img", { name: "Shop logo" });
  expect(image).toHaveAttribute("src", "data:image/png;base64,AA");
  expect(image).toHaveAttribute("width", "40");
});
