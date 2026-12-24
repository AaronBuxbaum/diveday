// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { GearReturnPane } from "./GearReturnPane";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const BENCH = {
  units: [
    { id: "11111111-1111-4111-8111-111111111111", label: "Reg #4" },
    { id: "22222222-2222-4222-8222-222222222222", label: "BCD #9" },
  ],
};

function renderPane(bench?: typeof BENCH) {
  renderStaff(
    <GearReturnPane
      fields={{ tripId: "t1", bookingId: "b1" }}
      action={async () => {}}
      returning="set"
      bench={bench}
    />,
  );
}

/**
 * **Pull it to the bench, only on a concern and never by default**. The fast answers ask nothing
 * more; the concern offers one unticked
 * box per unit, so a scratched mask does not take the regulator off the wall.
 */
describe("GearReturnPane's bench offer", () => {
  it("offers nothing until the concern is open", () => {
    renderPane(BENCH);
    expect(screen.queryByRole("group", { name: "Pull for service" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("offers one unticked box per unit once the concern is open", () => {
    renderPane(BENCH);
    fireEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }));
    expect(screen.getByRole("group", { name: "Pull for service" })).toBeTruthy();
    const reg = instance(screen.getByRole("checkbox", { name: "Reg #4" }), HTMLInputElement);
    const bcd = instance(screen.getByRole("checkbox", { name: "BCD #9" }), HTMLInputElement);
    expect(reg.checked).toBe(false);
    expect(bcd.checked).toBe(false);
    expect(reg.name).toBe("pull");
    expect(reg.value).toBe(BENCH.units[0]?.id);
  });

  it("posts only the ticked unit", () => {
    renderPane(BENCH);
    fireEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Reg #4" }));
    const form = screen.getByRole("checkbox", { name: "Reg #4" }).closest("form");
    if (!form) throw new Error("pane has no form");
    expect(new FormData(form).getAll("pull")).toEqual([BENCH.units[0]?.id]);
  });

  it("asks nothing extra where no bench is offered", () => {
    renderPane();
    fireEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

/**
 * **An open concern is the only answer on offer**: a tap on "All good" with the concern open used
 * to post the set as fine and throw away the typed note and every tick.
 */
describe("GearReturnPane's open concern", () => {
  it("hides the fast answers while the concern is open", () => {
    renderPane(BENCH);
    expect(screen.getByRole("button", { name: staff("gear.prep.returnAllGood") })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }));
    expect(screen.queryByRole("button", { name: staff("gear.prep.returnAllGood") })).toBeNull();
    expect(screen.queryByRole("button", { name: staff("gear.prep.returnFitAdjusted") })).toBeNull();
    // The only submit left is the concern itself.
    const submits = screen
      .getAllByRole("button")
      .filter((button) => instance(button, HTMLButtonElement).type === "submit");
    expect(submits.map((button) => button.textContent)).toEqual(["Service concern"]);
  });

  it("brings the fast answers back on Cancel, with the note and ticks gone", () => {
    renderPane(BENCH);
    fireEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }));
    expect(document.activeElement).toBe(screen.getByLabelText(staff("gear.prep.returnNoteLabel")));
    fireEvent.click(screen.getByRole("checkbox", { name: "Reg #4" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: staff("gear.prep.returnAllGood") })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByLabelText(staff("gear.prep.returnNoteLabel"))).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }),
    );
  });
});

/**
 * **Each answer posts its own outcome**: the outcome rides on the pressed button as the submitter,
 * so a tap on "Fit adjusted" must not record the set as fine.
 */
describe("GearReturnPane's answers", () => {
  function renderWithSpy() {
    const action = vi.fn(async (_data: FormData) => {});
    renderStaff(
      <GearReturnPane
        fields={{ tripId: "t1", bookingId: "b1" }}
        action={action}
        returning="set"
        bench={BENCH}
      />,
    );
    return action;
  }
  const posted = (action: ReturnType<typeof renderWithSpy>) => action.mock.calls[0]?.[0];

  it("posts all_good from All good", async () => {
    const action = renderWithSpy();
    await userEvent.click(screen.getByRole("button", { name: staff("gear.prep.returnAllGood") }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(posted(action)?.get("outcome")).toBe("all_good");
    expect(posted(action)?.get("bookingId")).toBe("b1");
  });

  it("posts fit_adjusted from Fit adjusted", async () => {
    const action = renderWithSpy();
    await userEvent.click(
      screen.getByRole("button", { name: staff("gear.prep.returnFitAdjusted") }),
    );
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(posted(action)?.get("outcome")).toBe("fit_adjusted");
  });

  it("posts service_concern, with its note and ticks, from the open concern", async () => {
    const action = renderWithSpy();
    await userEvent.click(
      screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }),
    );
    await userEvent.type(screen.getByLabelText(staff("gear.prep.returnNoteLabel")), "Torn strap");
    await userEvent.click(screen.getByRole("checkbox", { name: "Reg #4" }));
    await userEvent.click(
      screen.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }),
    );
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(posted(action)?.get("outcome")).toBe("service_concern");
    expect(posted(action)?.get("note")).toBe("Torn strap");
    expect(posted(action)?.getAll("pull")).toEqual([BENCH.units[0]?.id]);
  });
});
