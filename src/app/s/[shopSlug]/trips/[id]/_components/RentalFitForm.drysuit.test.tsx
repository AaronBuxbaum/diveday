// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiverRentalFit } from "@/db/gear/rental-fit";
import { diverTranslator } from "@/i18n/messages";
import { renderDiver } from "@/test/intl";
import { instance } from "@/test/narrow";
import { RentalFitForm } from "./RentalFitForm";
import { defaultPricing, emptyFit } from "./RentalFitForm.test-support";

const diver = diverTranslator("en-US");

const mockAction = vi.fn();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * A drysuit is offered on the drysuit grid, not the wetsuit's: the wall is racked by girth and cut.
 * Short cuts sit beside the existing grid (H-20260912-drysuit-sizes-diver-own).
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

  /** A size the grid cannot represent. */
  const offGrid = "ML, rock boot 9";

  function drysuitSelect(container: HTMLElement) {
    return instance(container.querySelector('select[name="drysuitSize"]'), HTMLSelectElement);
  }

  function submitted(container: HTMLElement, field: string) {
    const form = instance(container.querySelector("form"), HTMLFormElement);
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
    // The FormData, not merely the option's presence in the markup.
    expect(submitted(container, "drysuitSize")).toBe(offGrid);
    // The option carries words, not bare data.
    const stored = [...select.options].find((option) => option.value === offGrid);
    expect(stored?.textContent).toContain("on file from the shop");
  });

  it("clears the stored size when the diver says they are not sure", () => {
    // H-20260912-drysuit-sizes-diver-own wants this path to exist: "Not sure, help me fit it"
    // leaves the fit incomplete on purpose, so the hands-on fitting path picks the diver up.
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
    // Both are free text staff-side at the same cap, so both hold real off-grid values.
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
    const bcd = instance(container.querySelector('select[name="bcdSize"]'), HTMLSelectElement);
    const wetsuit = instance(
      container.querySelector('select[name="wetsuitSize"]'),
      HTMLSelectElement,
    );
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
    // The issue's own example is 15 characters and clears the old 20-character diver-side cap, so a
    // suite built only on it goes green while the 21-to-40 half ships a form the diver cannot save
    // at all.
    const long = "XXL tall, rock boot 13 wide, thick socks".slice(0, 40);
    expect(long).toHaveLength(40);
    const { container } = renderDrysuit({ drysuitSize: long });
    expect(drysuitSelect(container).value).toBe(long);
    expect(submitted(container, "drysuitSize")).toBe(long);
  });

  it("offers the drysuit grid, never the wetsuit scale", () => {
    const { container } = renderDrysuit();
    const select = instance(
      container.querySelector('select[name="drysuitSize"]'),
      HTMLSelectElement,
    );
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

  /** Parity with the wetsuit select one field above, which starts at `XS`. */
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
    const wetsuit = instance(
      container.querySelector('select[name="wetsuitSize"]'),
      HTMLSelectElement,
    );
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
      const select = instance(container.querySelector(`select[name="${name}"]`), HTMLSelectElement);
      expect([...select.options].map((option) => option.value)).toContain("XS");
    }
  });

  it("holds the gear match open until the drysuit has a size", () => {
    const { container } = renderDrysuit();
    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent(diver("rental.selectSizes"));
    const select = instance(
      container.querySelector('select[name="drysuitSize"]'),
      HTMLSelectElement,
    );
    fireEvent.change(select, { target: { value: "MT" } });
    expect(indicator).toHaveTextContent(diver("rental.matched"));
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
   * The drysuit tick silently answers a second question: the packing list gives a drysuit renter no
   * boots line at all, because a rental drysuit usually has its boots vulcanised on
   * (`src/lib/trips/dive-prep.ts`'s `rentedItems`).
   */
  it("says the boots come with the suit, one hover away", () => {
    renderDrysuit();
    const trigger = screen.getByRole("button", { name: "About Drysuit" });
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toMatch(
      /boots are part of the suit/i,
    );
    expect(
      screen.getByRole("radio", { name: diver("rental.suitChoices.rents_drysuit") }),
    ).toBeChecked();
  });
});
