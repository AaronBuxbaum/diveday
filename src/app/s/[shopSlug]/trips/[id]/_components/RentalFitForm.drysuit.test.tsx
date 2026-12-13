// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiverRentalFit } from "@/db/gear/rental-fit";
import { renderDiver } from "@/test/intl";
import { RentalFitForm } from "./RentalFitForm";
import { defaultPricing, emptyFit } from "./RentalFitForm.test-support";

const mockAction = vi.fn();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * A drysuit is offered on the drysuit grid, not the wetsuit's: the
 * wall is racked by girth and cut. The owner kept the existing grid and added
 * short cuts on 2026-11-10 (H-20260912-drysuit-sizes-diver-own).
 * Codes record a preference for a dock-side fit check, never a guaranteed fit.
 */
describe("RentalFitForm drysuit size (issue 1414)", () => {
  function renderDrysuit(fit?: Partial<DiverRentalFit>) {
    return renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={{ ...emptyFit, rentsDrysuit: true, ...fit }}
        rentalItems={["drysuit"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );
  }

  /**
   * A size the grid cannot represent.
   *
   * Staff keep free text for sizes and fit details beyond the diver's grid.
   * `ML` and `MLT`, for example, remain off-grid manufacturer codes. And
   * `drysuit_size` is the one field on the fit that reaches the packing list
   * verbatim, so "ML, rock boot 9" is how a neoprene-sock fleet says a diver
   * needs a boot — the crew find out at the dock if it goes missing.
   */
  const offGrid = "ML, rock boot 9";

  function drysuitSelect(container: HTMLElement) {
    return container.querySelector('select[name="drysuitSize"]') as HTMLSelectElement;
  }

  function submitted(container: HTMLElement, field: string) {
    const form = container.querySelector("form") as HTMLFormElement;
    return new FormData(form).get(field);
  }

  it("offers a stored off-grid size, and a save that ignores the box keeps it", () => {
    const { container } = renderDrysuit({ drysuitSize: offGrid });
    const select = drysuitSelect(container);
    expect(select.value).toBe(offGrid);
    expect([...select.options].map((option) => option.value)).toEqual([
      "",
      offGrid,
      "XS",
      "S",
      "M",
      "MS",
      "MT",
      "L",
      "LS",
      "LT",
      "XL",
      "XLS",
      "XLT",
      "XXL",
    ]);
    // The FormData, not merely the option's presence in the markup. Before the
    // fix the option assertion is what a naive test checks and it is the
    // *serialization* that loses the value: an unselected single select
    // contributes no entry at all, so the column was overwritten the moment
    // anybody touched the box.
    expect(submitted(container, "drysuitSize")).toBe(offGrid);
    // The option carries words, not bare data. Unlabelled it reads as a
    // mistake to tidy up, and the diver's plausible correction to a clean
    // letter is the same data loss arriving through the front door.
    const stored = [...select.options].find((option) => option.value === offGrid);
    expect(stored?.textContent).toContain("on file from the shop");
  });

  it("clears the stored size when the diver says they are not sure", () => {
    // H-20260912-drysuit-sizes-diver-own wants this path to exist: "Not sure, help me fit it" leaves the fit
    // incomplete on purpose, so the hands-on fitting path picks the diver up.
    // Pinned so the next reader knows the clearing is a decision and not the
    // bug above wearing a different hat — an empty string reaches
    // `recordRentalFit` as a present key and nulls the column, which is the
    // visible gap, not the silent overwrite.
    const { container } = renderDrysuit({ drysuitSize: offGrid });
    fireEvent.change(drysuitSelect(container), { target: { value: "" } });
    expect(submitted(container, "drysuitSize")).toBe("");
  });

  it("still lets a deliberate change win", () => {
    const { container } = renderDrysuit({ drysuitSize: offGrid });
    fireEvent.change(drysuitSelect(container), { target: { value: "MT" } });
    expect(submitted(container, "drysuitSize")).toBe("MT");
  });

  it("offers a stored off-grid size on the BCD and wetsuit selects too", () => {
    // Both are free text staff-side at the same cap, so both hold real
    // off-grid values. The helper is applied to all three selects; without a
    // test for two of them the generalization is incidental rather than pinned.
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={{
          ...emptyFit,
          rentsBcd: true,
          bcdSize: "M, short straps",
          rentsWetsuit: true,
          wetsuitSize: "M short",
        }}
        rentalItems={["bcd", "wetsuit"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );
    const bcd = container.querySelector('select[name="bcdSize"]') as HTMLSelectElement;
    const wetsuit = container.querySelector('select[name="wetsuitSize"]') as HTMLSelectElement;
    expect(bcd.value).toBe("M, short straps");
    expect(wetsuit.value).toBe("M short");
    expect(submitted(container, "bcdSize")).toBe("M, short straps");
    expect(submitted(container, "wetsuitSize")).toBe("M short");
  });

  it("adds no duplicate option for a size already on the grid", () => {
    const { container } = renderDrysuit({ drysuitSize: "MT" });
    const select = drysuitSelect(container);
    expect(select.value).toBe("MT");
    expect([...select.options].map((option) => option.value)).toEqual([
      "",
      "XS",
      "S",
      "M",
      "MS",
      "MT",
      "L",
      "LS",
      "LT",
      "XL",
      "XLS",
      "XLT",
      "XXL",
    ]);
  });

  it("keeps a stored size longer than the diver form's old cap", () => {
    // The issue's own example is 15 characters and clears the old 20-character
    // diver-side cap, so a suite built only on it goes green while the
    // 21-to-40 half ships a form the diver cannot save at all. Asserted at the
    // staff writer's full limit so the case cannot silently shrink.
    const long = "XXL tall, rock boot 13 wide, thick socks".slice(0, 40);
    expect(long).toHaveLength(40);
    const { container } = renderDrysuit({ drysuitSize: long });
    expect(drysuitSelect(container).value).toBe(long);
    expect(submitted(container, "drysuitSize")).toBe(long);
  });

  it("offers the drysuit grid, never the wetsuit scale", () => {
    const { container } = renderDrysuit();
    const select = container.querySelector('select[name="drysuitSize"]') as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual([
      "",
      "XS",
      "S",
      "M",
      "MS",
      "MT",
      "L",
      "LS",
      "LT",
      "XL",
      "XLS",
      "XLT",
      "XXL",
    ]);
  });

  /**
   * Parity with the wetsuit select one field above, which starts at `XS`. A
   * drysuit grid that keeps `XXL` and drops `XS` reads as a bug to the diver it
   * excludes, and a cold-water fleet stocks the small end because a large share
   * of its drysuit divers are small-framed.
   */
  it("starts where the wetsuit select starts", () => {
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={{ ...emptyFit, rentsWetsuit: true, rentsDrysuit: true }}
        rentalItems={["wetsuit", "drysuit"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );
    const wetsuit = container.querySelector('select[name="wetsuitSize"]') as HTMLSelectElement;
    expect([...wetsuit.options].map((option) => option.value)).toEqual([
      "",
      "XS",
      "S",
      "M",
      "L",
      "XL",
      "XXL",
    ]);
    expect(screen.queryByLabelText(/height|body weight|shoe size/i)).not.toBeInTheDocument();
    for (const name of ["wetsuitSize", "drysuitSize"]) {
      const select = container.querySelector(`select[name="${name}"]`) as HTMLSelectElement;
      expect([...select.options].map((option) => option.value)).toContain("XS");
    }
  });

  it("holds the gear match open until the drysuit has a size", () => {
    const { container } = renderDrysuit();
    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Select sizes to confirm your gear match.");
    const select = container.querySelector('select[name="drysuitSize"]') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "MT" } });
    expect(indicator).toHaveTextContent("Sizes recorded");
  });

  it("never asks a shop that does not rent drysuits", () => {
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={{ ...emptyFit, rentsBcd: true }}
        rentalItems={["bcd"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );
    expect(container.querySelector('select[name="drysuitSize"]')).toBeNull();
  });

  /**
   * The drysuit tick silently answers a second question: the packing list gives
   * a drysuit renter no boots line at all, because a rental drysuit usually has
   * its boots vulcanised on (`src/lib/trips/dive-prep.ts`'s `rentedItems`). This hint
   * is the only place a diver ever reads that, so they neither pack a pair
   * against a suit that already has them nor turn up expecting to be handed
   * one. Same shape as the two jargon hints: in the DOM, wired by
   * `aria-describedby`, and out of the checkbox's accessible name.
   */
  it("says the boots come with the suit, one hover away", () => {
    renderDrysuit();
    const trigger = screen.getByRole("button", { name: "About Drysuit" });
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toMatch(
      /boots are part of the suit/i,
    );
    expect(screen.getByRole("radio", { name: "Rent a drysuit" })).toBeChecked();
  });
});
