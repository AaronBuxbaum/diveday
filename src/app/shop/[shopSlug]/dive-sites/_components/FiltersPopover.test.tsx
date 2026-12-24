// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FiltersPopover } from "./FiltersPopover";

afterEach(cleanup);

async function openPopover() {
  const { container } = render(
    <>
      <FiltersPopover label="Filters" activeCount={0}>
        <a href="#reef">Reef</a>
      </FiltersPopover>
      <p>Outside</p>
    </>,
  );
  const details = container.querySelector("details");
  if (!details) throw new Error("Missing popover");
  await act(async () => {
    details.open = true;
    fireEvent(details, new Event("toggle"));
  });
  return details;
}

it("closes on a press outside, not on one inside", async () => {
  const details = await openPopover();
  fireEvent.pointerDown(screen.getByText("Reef"));
  expect(details.open).toBe(true);
  fireEvent.pointerDown(screen.getByText("Outside"));
  expect(details.open).toBe(false);
});

it("closes on Escape", async () => {
  const details = await openPopover();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(details.open).toBe(false);
});

it("closes once a filter is followed", async () => {
  const details = await openPopover();
  fireEvent.click(screen.getByText("Reef"));
  expect(details.open).toBe(false);
});
