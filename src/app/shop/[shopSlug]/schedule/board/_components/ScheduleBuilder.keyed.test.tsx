// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduleBuilder, type ScheduleBuilderContext } from "./ScheduleBuilder";
import {
  actions,
  baseTrip,
  COPY,
  type FixtureDay,
  loadMovePreflight,
  loadOptions,
  MORE,
  PRICE,
  resetScheduleBuilderFixtures,
  setMockVisit,
  weekFrom,
} from "./schedule-builder-test-fixtures";

vi.mock("next/navigation", async () => {
  const navigation = await import("./schedule-builder-test-fixtures");
  return {
    usePathname: navigation.usePathname,
    useRouter: navigation.useRouter,
    useSearchParams: navigation.useSearchParams,
  };
});

afterEach(resetScheduleBuilderFixtures);

const days: FixtureDay[] = [
  {
    dateIso: "2026-08-01",
    label: "Sat, Aug 1",
    parts: { weekday: "Sat", day: "1", month: "Aug" },
    trips: [baseTrip()],
  },
];

function builder(openAdd: ScheduleBuilderContext["openAdd"]) {
  return (
    <ScheduleBuilder
      context={{
        shopSlug: "blue-mantis",
        week: weekFrom(days),
        loadOptions,
        loadMovePreflight,
        price: PRICE,
        actions,
        defaultDateIso: "2026-08-01",
        canConfigure: true,
        locale: "en-US",
        copy: COPY,
        more: MORE,
        initialCourse: null,
        openAdd,
      }}
    />
  );
}

it("draws the add panel on the very render the header link lands", () => {
  const panelInEachCommit: boolean[] = [];
  const recordCommit = () =>
    panelInEachCommit.push(screen.queryByPlaceholderText(COPY.titlePlaceholder) !== null);
  const board = (openAdd: ScheduleBuilderContext["openAdd"]) => (
    <Profiler id="board" onRender={recordCommit}>
      {builder(openAdd)}
    </Profiler>
  );
  const { rerender } = render(board("closed"));

  panelInEachCommit.length = 0;
  rerender(board("quick"));

  expect(panelInEachCommit.length).toBeGreaterThan(0);
  expect(panelInEachCommit).not.toContain(false);
});

it("opens a fresh visit to the board with no panel from the visit before", async () => {
  const { rerender } = render(builder("closed"));
  await userEvent.click(
    screen.getByRole("button", { name: /^Move, copy, or remove Two-Tank Reef/ }),
  );
  await userEvent.click(screen.getByRole("button", { name: /^Move Two-Tank Reef/ }));
  expect(screen.getByLabelText(COPY.newDate)).toBeInTheDocument();

  setMockVisit("_b_4_");
  rerender(builder("closed"));

  expect(screen.queryByLabelText(COPY.newDate)).not.toBeInTheDocument();
});

it("opens the add panel again from the header after a Cancel", async () => {
  const { rerender } = render(builder("quick"));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByPlaceholderText(COPY.titlePlaceholder)).not.toBeInTheDocument();

  rerender(builder("closed"));
  rerender(builder("quick"));

  expect(screen.getByPlaceholderText(COPY.titlePlaceholder)).toBeInTheDocument();
});

it("keeps a row's action list open when the Cancel before it finishes clearing the link", async () => {
  const { rerender } = render(builder("quick"));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(
    screen.getByRole("button", { name: /^Move, copy, or remove Two-Tank Reef/ }),
  );
  expect(screen.getByRole("button", { name: /^Move Two-Tank Reef/ })).toBeInTheDocument();

  rerender(builder("closed"));

  expect(screen.getByRole("button", { name: /^Move Two-Tank Reef/ })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^Move Two-Tank Reef/ }));
  expect(screen.getByLabelText(COPY.newDate)).toBeInTheDocument();
});
