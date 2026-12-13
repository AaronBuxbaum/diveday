// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

describe("RentalFitForm defaults", () => {
  /**
   * The post-booking form keeps seeding from `RentableItem.defaultRented` — it
   * is a *plan*, not a charge, and a diver with nothing on file is best served
   * by the shop's usual kit already ticked. Only the checkout picker
   * (`BookingGearFields`) deliberately ignores that flag, because there the
   * same tick puts money on a card.
   */
  it("still pre-checks the shop's usual kit for a diver with no fit on file", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "mask", "fins", "gopro"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    expect(screen.getByRole("checkbox", { name: /^BCD/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Fins/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Mask/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^GoPro/ })).not.toBeChecked();
  });

  it("lets a saved fit that rents nothing stay empty", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
        rentalItems={["bcd", "fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    expect(screen.getByRole("checkbox", { name: /^BCD/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Fins/ })).not.toBeChecked();
  });
});

describe("RentalFitForm geometry", () => {
  function renderPriced() {
    return renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "wetsuit", "fins"]}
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

  /** The `gap-x-*` step of a two-column grid, or its shorthand `gap-*`. */
  const gutter = (grid: Element | null) =>
    /(?:^|\s)gap-x-(\S+)/.exec(grid?.className ?? "")?.[1] ??
    /(?:^|\s)gap-(\d\S*)/.exec(grid?.className ?? "")?.[1];

  it("splits the items' grid on the size fields' gutter", () => {
    // The checkbox grid was hand-rolled at `gap-2` over size fields laid out by
    // `FieldGrid` at `gap-x-4`, so the two grids' column edges stood 4px apart
    // either side of the gutter (K-475: 644 against 648).
    renderPriced();
    const items = screen.getByRole("checkbox", { name: /^BCD/ }).closest(".sm\\:grid-cols-2");
    const sizes = screen.getByLabelText(/BCD size/).closest(".sm\\:grid-cols-2");
    expect(items).not.toBeNull();
    expect(sizes).not.toBeNull();
    expect(items).not.toBe(sizes);
    expect(gutter(items)).toBe(gutter(sizes));
  });

  it("holds every item's info marker on one line, whatever its price's length", () => {
    // The marker sits before the price, so the price's width places it.
    // Proportional figures walked it 2px between "$15.00" and "$35.00"
    // (K-476); tabular ones still walked it a whole figure between "$8.00"
    // and "$35.00" (K-476 review). Each price now keeps the widest price's
    // width, in tabular figures, and ends on the pill's edge.
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "drysuit", "weights"]}
        course={null}
        pricing={{
          ...defaultPricing,
          perItemCents: { ...defaultPricing.perItemCents, bcd: 800, drysuit: 3500 },
        }}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );
    // The drysuit is a suit choice now, a radio rather than a tick (H-20260916-rental-fit-describe-shop), and
    // it keeps the same price column as the ticks.
    const priceOf = (role: "checkbox" | "radio", item: RegExp) =>
      screen.getByRole(role, { name: item }).closest("label")?.parentElement?.lastElementChild;
    for (const [role, item, own] of [
      ["checkbox", /^BCD/, "$8.00"],
      ["radio", /^Rent a drysuit/, "$35.00"],
      ["checkbox", /^Weights/, "$5.00"],
    ] as const) {
      const price = priceOf(role, item);
      expect(price, own).toHaveClass("tabular-nums", "text-end");
      const shown = [...(price?.children ?? [])].filter((c) => !c.hasAttribute("aria-hidden"));
      expect(
        shown.map((c) => c.textContent),
        own,
      ).toEqual([own]);
      // The widest price, held invisibly under a shorter one, sets its width.
      const held = price?.querySelector("[aria-hidden='true']");
      expect(held?.textContent ?? own, own).toBe("$35.00");
    }
  });
});

describe("RentalFitForm scope", () => {
  it("no longer carries the free-text note — it is its own question now (issue 627)", () => {
    // "Anything else the crew should know?" is a category of its own on
    // `/ready`, saved on its own (`saveDayOfDetailsFromReady`), so it is no longer a
    // trailing field of the gear form. Two boxes for one answer is how a diver
    // ends up writing it in the one the crew is not reading.
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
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

    expect(screen.queryByLabelText(/anything else/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /anything else/i })).not.toBeInTheDocument();
  });
});

describe("RentalFitForm nitrox gate", () => {
  it("drops the nitrox box on a course taught on air", () => {
    // The same two gates the booking page applies (`nitroxAvailableOn`), so a
    // diver cannot be offered enriched air here after being refused it at
    // checkout — or the other way round.
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "nitrox"]}
        course={{ nitroxCompatible: false }}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    expect(screen.getByRole("checkbox", { name: /^BCD/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /nitrox/i })).not.toBeInTheDocument();
  });

  it("keeps it on a course that runs on nitrox at a shop that fills it", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "nitrox"]}
        course={{ nitroxCompatible: true }}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    expect(screen.getByRole("checkbox", { name: /nitrox/i })).toBeInTheDocument();
  });
});

describe("RentalFitForm nitrox card gate", () => {
  function renderNitrox(props: {
    wantsNitrox: boolean;
    nitroxCardVerified: boolean;
    nitroxCardOnFile?: boolean;
    nitroxCardEntryOffered?: boolean;
  }) {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={null}
        rentalItems={["bcd", "nitrox"]}
        course={{ nitroxCompatible: true }}
        pricing={defaultPricing}
        plannedDives={2}
        saved={false}
        currency="usd"
        {...props}
      />,
    );
  }

  it("never asks for the card here — it is a certification, and it is captured with the others", async () => {
    // The two boxes this form used to grow when the request was ticked now live
    // behind the "Add your nitrox card" disclosure in the certification
    // checklist row, beside the level and specialty cards. Asking twice for one
    // card is how a diver ends up filing it in the place the shop is not
    // looking.
    const user = userEvent.setup();
    renderNitrox({
      wantsNitrox: true,
      nitroxCardVerified: false,
      nitroxCardOnFile: true,
    });
    await user.click(screen.getByRole("checkbox", { name: /nitrox/i }));
    expect(screen.queryByLabelText(/nitrox card number/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/nitrox agency/i)).not.toBeInTheDocument();
  });

  it("hides the request entirely until a card is on file (issue 627)", () => {
    // Was a disabled checkbox under a line pointing at the card disclosure. A
    // control a diver cannot use is a question they have to work out the answer
    // to; the section simply is not here until the card that makes it real is.
    renderNitrox({
      wantsNitrox: false,
      nitroxCardVerified: false,
      nitroxCardEntryOffered: true,
    });
    expect(screen.queryByRole("checkbox", { name: /nitrox/i })).not.toBeInTheDocument();
    // And the sentence that pointed at the disclosure is gone with it.
    expect(screen.queryByText(/add your nitrox card above/i)).not.toBeInTheDocument();
  });

  it("shows the request the moment a card is on file, sighted or not", () => {
    // A card the shop has not verified yet is enough: the diver has said what
    // they hold, and the fill gate (`authorizesNitroxFill`) is a separate,
    // stricter question asked at the tank.
    renderNitrox({
      wantsNitrox: false,
      nitroxCardVerified: false,
      nitroxCardOnFile: true,
    });
    expect(screen.getByRole("checkbox", { name: /nitrox/i })).toBeEnabled();
  });

  it("never hides a request the diver already has, so saving cannot erase it", () => {
    // An absent checkbox submits nothing, and `saveFitFromReady` writes that
    // absence as `wantsNitrox: false` — so hiding a live request would delete
    // it the next time this form was saved for any other reason. The booking
    // form gates nothing, which is exactly where such a request comes from.
    renderNitrox({
      wantsNitrox: true,
      nitroxCardVerified: false,
      nitroxCardEntryOffered: true,
    });
    const box = screen.getByRole("checkbox", { name: /nitrox/i });
    expect(box).toBeEnabled();
    expect(box).toBeChecked();
  });

  it("leaves the request standing on a page offering no card disclosure", () => {
    // A departure gating on nothing renders no certification row, so `/ready`
    // offers no card entry — and a diver can still arrive here carrying a
    // request made on the booking form, which gates nothing. Hiding the box
    // there would strand that request with nowhere on the page to restate it.
    renderNitrox({ wantsNitrox: true, nitroxCardVerified: false });
    expect(screen.getByRole("checkbox", { name: /nitrox/i })).toBeEnabled();
    expect(screen.queryByText(/check your nitrox card/i)).not.toBeInTheDocument();
  });

  it("keeps the box on a page offering no card disclosure", () => {
    // A departure that gates on nothing renders no certification row, so there
    // is nowhere on the page for a card to go — and hiding the box there would
    // leave a diver who wants nitrox no way to say so at all.
    renderNitrox({ wantsNitrox: false, nitroxCardVerified: false });
    expect(screen.getByRole("checkbox", { name: /nitrox/i })).toBeEnabled();
  });
});

describe("RentalFitForm Gear-Status Light-up Indicator", () => {
  it("renders 'Bringing own gear' by default if no rentals selected", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
        rentalItems={["bcd", "fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Bringing own gear, so no rental needed");
  });

  it("renders 'Select sizes' when rentals are selected but size is missing", () => {
    const fitWithRentals = { ...emptyFit, rentsBcd: true };
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={fitWithRentals}
        rentalItems={["bcd", "fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Select sizes to confirm your gear match.");
  });

  it("renders the recorded-size and dock-check message when all sizes are confirmed", () => {
    const confirmedFit = { ...emptyFit, rentsBcd: true, bcdSize: "M" };
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={confirmedFit}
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

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Sizes recorded");
  });

  it("updates dynamically when user checks a rental and inputs a size", () => {
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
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

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Bringing own gear, so no rental needed");

    // Check BCD rental checkbox by selecting specifically input[type="checkbox"] label
    const bcdCheckbox = screen.getByLabelText(/bcd/i, {
      selector: 'input[type="checkbox"]',
    }) as HTMLInputElement;
    fireEvent.click(bcdCheckbox);

    // Indicator should now tell the user to select sizes
    expect(indicator).toHaveTextContent("Select sizes to confirm your gear match.");

    // Select BCD size
    const bcdSelect = container.querySelector('select[name="bcdSize"]') as HTMLSelectElement;
    fireEvent.change(bcdSelect, { target: { value: "L" } });

    // Indicator should now light up
    expect(indicator).toHaveTextContent("Sizes recorded");
  });

  it("renders the recorded-size message for a wetsuit once its size is provided", () => {
    const wetsuitFit = { ...emptyFit, rentsWetsuit: true };
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={wetsuitFit}
        rentalItems={["wetsuit"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Select sizes to confirm your gear match.");

    // Select wetsuit size
    const wetsuitSelect = container.querySelector(
      'select[name="wetsuitSize"]',
    ) as HTMLSelectElement;
    fireEvent.change(wetsuitSelect, { target: { value: "M" } });

    expect(indicator).toHaveTextContent("Sizes recorded");
  });

  it("renders the recorded-size message for mask/fins because fin size is optional", () => {
    const finsFit = { ...emptyFit, rentsFins: true };
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={finsFit}
        rentalItems={["fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Sizes recorded");
  });

  it("confirms gear match when BCD size is provided even if optional fin size is empty", () => {
    const mixedFit = { ...emptyFit, rentsBcd: true, rentsFins: true };
    const { container } = renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={mixedFit}
        rentalItems={["bcd", "fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="usd"
      />,
    );

    const indicator = screen.getByTestId("gear-status-indicator");
    expect(indicator).toHaveTextContent("Select sizes to confirm your gear match.");

    // Select BCD size
    const bcdSelect = container.querySelector('select[name="bcdSize"]') as HTMLSelectElement;
    fireEvent.change(bcdSelect, { target: { value: "L" } });

    // Should be confirmed even though fin size is not provided
    expect(indicator).toHaveTextContent("Sizes recorded");
  });
});

/**
 * **The suit is one choice** (H-20260916-rental-fit-describe-shop). A diver dives one
 * suit, and most drysuit divers own theirs; two independent ticks could say
 * neither of those things.
 */
describe("RentalFitForm suit choice", () => {
  function renderSuit(fit: DiverRentalFit | null, rentalItems: string[]) {
    return renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={fit}
        rentalItems={rentalItems}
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

  it("opens on the diver's own drysuit when that is what they said", () => {
    renderSuit({ ...emptyFit, divesDry: true }, ["bcd", "wetsuit", "drysuit"]);
    expect(screen.getByRole("radio", { name: "My own drysuit" })).toBeChecked();
  });

  it("keeps a rented drysuit selected after the shop stops renting them", () => {
    // Left off the list, the next save would post the diver's answer as a
    // different one (issue #1755's rule, applied to a radio).
    renderSuit({ ...emptyFit, rentsDrysuit: true, divesDry: true }, ["bcd", "wetsuit"]);
    expect(screen.getByRole("radio", { name: /^Rent a drysuit/ })).toBeChecked();
  });

  it("posts the one answer as `suit`", () => {
    renderSuit({ ...emptyFit, rentsWetsuit: true }, ["wetsuit", "drysuit"]);
    fireEvent.click(screen.getByRole("radio", { name: "My own drysuit" }));
    const form = screen.getByRole("radio", { name: "My own drysuit" }).closest("form");
    expect(new FormData(form ?? undefined).getAll("suit")).toEqual(["own_drysuit"]);
  });

  it("gives a drysuit example for the weighting once the diver picks a drysuit", () => {
    // A wetsuit number is short for a dry diver, and the example is the one
    // sentence on the form that suggests a number (H-20260916-rental-fit-describe-shop).
    renderSuit({ ...emptyFit, rentsWeights: true }, ["weights", "wetsuit"]);
    const weighting = () => screen.getByRole("textbox", { name: /^Usual weight setup/ });
    expect(weighting()).toHaveAttribute("placeholder", "e.g. 16 lb with a 3 mm suit");
    fireEvent.click(screen.getByRole("radio", { name: "My own drysuit" }));
    expect(weighting()).toHaveAttribute("placeholder", "e.g. 22 lb with a drysuit and undersuit");
  });

  it("starts a diver with no fit on the wetsuit the shop rents", () => {
    renderSuit(null, ["bcd", "wetsuit"]);
    expect(screen.getByRole("radio", { name: /^Rent a wetsuit/ })).toBeChecked();
  });
});

describe("RentalFitForm currency (task 35)", () => {
  it("prices the rental list in the shop's currency, not dollars", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
        rentalItems={["bcd", "fins"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="mxn"
      />,
    );

    // 1500 minor units of MXN is $15.00 in pesos — the glyph and the grouping
    // both come from the currency, never a hardcoded USD formatter.
    expect(screen.getByText("MX$15.00")).toBeInTheDocument();
    expect(screen.queryByText("$15.00")).not.toBeInTheDocument();
  });

  it("does not divide a zero-decimal currency by a hundred", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
        rentalItems={["bcd"]}
        course={null}
        pricing={defaultPricing}
        wantsNitrox={false}
        nitroxCardVerified={false}
        plannedDives={2}
        saved={false}
        currency="jpy"
      />,
    );

    // JPY stores whole yen, so 1500 is ¥1,500 — a literal `/ 100` would
    // quote the BCD at ¥15.
    expect(screen.getByText("¥1,500")).toBeInTheDocument();
  });

  it("still reads as dollars for a usd shop", () => {
    renderDiver(
      <RentalFitForm
        action={mockAction}
        rentalFit={emptyFit}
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

    expect(screen.getByText("$15.00")).toBeInTheDocument();
  });
});
