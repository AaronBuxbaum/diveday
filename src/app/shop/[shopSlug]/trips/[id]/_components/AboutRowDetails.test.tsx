// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { AboutRowDetails } from "./AboutRowDetails";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const row = (open: boolean) => (
  <AboutRowDetails id="crew" label="Crew" open={open}>
    <p id="inside">Crew editor</p>
  </AboutRowDetails>
);

it("opens when the server's floor rises, and stays open when it falls", () => {
  const { rerender } = render(row(false));
  const details = screen.getByLabelText("Crew");
  expect(details).not.toHaveAttribute("open");
  rerender(row(true));
  expect(details).toHaveAttribute("open");
  rerender(row(false));
  expect(details).toHaveAttribute("open");
  instance(details, HTMLDetailsElement).open = false;
  fireEvent(details, new Event("toggle"));
  expect(details).not.toHaveAttribute("open");
});

it("opens on arrival at a link to something inside it", () => {
  window.location.hash = "#inside";
  render(row(false));
  expect(screen.getByLabelText("Crew")).toHaveAttribute("open");
});
