// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import "@/test/client-navigation";
import { CheckpointGapGuard } from "./CheckpointGapGuard";

afterEach(cleanup);

const prompt = (dive: number) => ({
  key: `after_dive_${dive}`,
  href: `?checkpoint=after_dive_${dive}`,
  line: `Not marked before dive ${dive}.`,
  openAnyway: "Open anyway",
  back: "Back to the dock",
  backKey: "departure",
  backHref: "?checkpoint=departure",
});

it("puts focus on the warning, and moves it when another checkpoint is tapped", () => {
  render(
    <CheckpointGapGuard prompts={[prompt(1), prompt(2)]} current="departure">
      <a data-key="after_dive_1" href="#one">
        Dive 1
      </a>
      <a data-key="after_dive_2" href="#two">
        Dive 2
      </a>
    </CheckpointGapGuard>,
  );
  fireEvent.click(screen.getByRole("link", { name: "Dive 1" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Not marked before dive 1.");
  expect(screen.getByRole("alert")).toHaveFocus();
  screen.getByRole("link", { name: "Dive 2" }).focus();
  fireEvent.click(screen.getByRole("link", { name: "Dive 2" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Not marked before dive 2.");
  expect(screen.getByRole("alert")).toHaveFocus();
});
