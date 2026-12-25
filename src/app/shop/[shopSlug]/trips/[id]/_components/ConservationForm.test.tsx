// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { ConservationActions } from "./ConservationActions";
import { ConservationForm } from "./ConservationForm";

const staff = staffTranslator("en-US");

const save = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
vi.mock("@/app/actions/undo", () => ({ undoAction: undo }));
vi.mock("../conservation-actions", () => ({ recordConservationAction: save }));
afterEach(cleanup);
beforeEach(() => {
  save.mockReset();
  undo.mockReset();
});
const copy = {
  lionfishHint:
    "Record lionfish removed under local invasive-species rules. Follow local permit and handling requirements.",
  errors: {
    invalid:
      "Enter a positive measured quantity, with whole numbers for items and fish. Keep the location under 120 characters and the note under 500.",
    stale: "This record changed. Refresh the page before editing it again.",
  },
};

it.each(["invalid", "stale"] as const)(
  "keeps the draft when the server refuses it as %s",
  async (reason) => {
    save.mockResolvedValue({ ok: false, reason });
    renderStaff(
      <ConservationActions tripId="departure">
        <ConservationForm tripId="departure" />
      </ConservationActions>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "1.5");
    await user.type(
      screen.getByRole("textbox", { name: /^What was collected/ }),
      "Keep my collection note",
    );
    await user.click(screen.getByRole("button", { name: /^Record an action$/ }));
    expect(await screen.findByText(copy.errors[reason])).toBeVisible();
    expect(screen.getByRole("spinbutton", { name: "Quantity" })).toHaveValue(1.5);
    expect(screen.getByRole("textbox", { name: /^What was collected/ })).toHaveValue(
      "Keep my collection note",
    );
  },
);

it("deletes immediately and keeps an Undo action above the removed row", async () => {
  save.mockResolvedValue({ ok: true, targetId: "record", undo: { id: "record", revision: 2 } });
  const view = renderStaff(
    <ConservationActions tripId="departure">
      <ConservationForm
        tripId="departure"
        row={{
          id: "record",
          revision: 1,
          kind: "litter_kg",
          quantity: 1,
          location: "Reef",
          note: "Litter",
        }}
      />
    </ConservationActions>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Delete" }));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
  view.rerender(
    <ConservationActions tripId="departure">
      <p>Empty</p>
    </ConservationActions>,
  );
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  save.mockResolvedValue({ ok: true, targetId: "record" });
  await userEvent.setup().click(screen.getByRole("button", { name: "Undo" }));
  const form = instance(undo.mock.calls.at(-1)?.[0], FormData);
  expect(form.get("undo")).toBe("trip-conservation");
  expect(form.get("undoRevision")).toBe("2");
});

it("uses whole counts and local guidance only for lionfish, and preserves a draft on kind changes", async () => {
  renderStaff(
    <ConservationActions tripId="departure">
      <ConservationForm tripId="departure" />
    </ConservationActions>,
  );
  const user = userEvent.setup();
  const kind = screen.getByRole("combobox", { name: staff("trips.conservation.kind") });
  const quantity = screen.getByRole("spinbutton", { name: "Quantity" });
  await user.type(quantity, "1.5");
  await user.selectOptions(kind, "lionfish_count");
  expect(screen.getByText(copy.lionfishHint)).toBeVisible();
  expect(quantity).toHaveAttribute("step", "1");
  expect(quantity).toHaveAttribute("min", "1");
  expect(quantity).toHaveValue(1.5);
  expect(quantity).toBeInvalid();
  await user.clear(quantity);
  await user.type(quantity, "3");
  expect(quantity).toBeValid();
  await user.selectOptions(kind, "line_m");
  expect(screen.queryByText(copy.lionfishHint)).not.toBeInTheDocument();
  expect(quantity).toHaveAttribute("step", "0.01");
  expect(quantity).toHaveValue(3);
});

it.each([
  { ok: true, targetId: undefined },
  { ok: false, reason: "stale" },
])("keeps the chosen kind on screen after the answer %o", async (answer) => {
  save.mockResolvedValue(answer);
  renderStaff(
    <ConservationActions tripId="departure">
      <ConservationForm tripId="departure" />
    </ConservationActions>,
  );
  const user = userEvent.setup();
  const kind = screen.getByRole("combobox", { name: staff("trips.conservation.kind") });
  await user.selectOptions(kind, "lionfish_count");
  await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "3");
  await user.click(screen.getByRole("button", { name: staff("trips.conservation.add") }));
  await screen.findByText(
    answer.ok ? staff("trips.conservation.saved") : staff("trips.conservation.errors.stale"),
  );
  expect(kind).toHaveValue("lionfish_count");
  expect(screen.getByText(copy.lionfishHint)).toBeVisible();
});
