// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { PrintedStage } from "./PrintedStage";
import { StageStrip, type StageStripFacts } from "./StageStrip";

const staff = staffTranslator("en-US");

/**
 * **The crew's control on a safety surface** — ADR
 * 20260904-reef-all-the-way-down, decision 2, Budget rule 4.
 */
const TAPS = [
  { stage: "boarding", label: "Boarding", shortLabel: "Board" },
  { stage: "underway", label: "Underway", shortLabel: "Out" },
  { stage: "surface", label: "Surface", shortLabel: "Surface" },
  { stage: "heading_in", label: "Heading in", shortLabel: "Inbound" },
  { stage: "home", label: "Home", shortLabel: "Home" },
] as const;
const REFUSAL = "That didn’t save. Check your connection and tap again.";

const noop = async () => ({ ok: true, rollCallOpen: false }) as const;

afterEach(cleanup);

describe("StageStrip", () => {
  it("offers the five words the crew taps", () => {
    renderStaff(<StageStrip action={noop} current={null} />);
    for (const tap of TAPS) {
      expect(screen.getByRole("button", { name: tap.label })).toBeInTheDocument();
    }
  });

  it("presses exactly the word the crew last said", () => {
    renderStaff(
      <StageStrip action={noop} recordedLine="Keiko Tanaka · 7:04 AM" current="underway" />,
    );
    expect(screen.getByRole("button", { name: "Underway" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    for (const label of ["Boarding", "Surface", "Heading in", "Home"]) {
      expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "false");
    }
    expect(screen.getByText("Keiko Tanaka · 7:04 AM")).toBeInTheDocument();
  });

  it("says nothing about a stage nobody set, and never says Unknown", () => {
    const { container } = renderStaff(<StageStrip action={noop} current={null} />);
    for (const tap of TAPS) {
      expect(screen.getByRole("button", { name: tap.label })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
    expect(container.textContent).not.toMatch(/unknown/i);
  });

  it("lays the five words on one row that scrolls inside its track, never wrapping", () => {
    // At 390 the wrapping flex row broke 4 + 1,
    // and the 3 + 2 grid that followed still took two rows (visual review
    // 2026-10-24, B06). jsdom has no layout, so this pins one row of equal
    // columns, the boat's one segment style, and the short word below `sm`.
    renderStaff(<StageStrip action={noop} current="surface" />);
    const row = screen.getByRole("button", { name: "Home" }).closest("form")?.parentElement;
    expect(row).toHaveClass("grid", "grid-flow-col", "overflow-x-auto");
    expect(row).not.toHaveClass("flex-wrap");
    expect(row).not.toHaveClass("grid-cols-3");
    for (const tap of TAPS) {
      const button = screen.getByRole("button", { name: tap.label });
      expect(button).toHaveClass("w-full", "min-h-14", "touch-manipulation");
      expect(button.querySelector(".sm\\:hidden")).toHaveTextContent(tap.shortLabel);
    }
    expect(screen.getByRole("button", { name: "Surface" })).toHaveClass("bg-primary");
    expect(screen.getByRole("button", { name: "Home" })).not.toHaveClass("bg-primary");
  });

  it("shows that Out and Surface can repeat without locking any stage", () => {
    renderStaff(<StageStrip action={noop} current="surface" />);
    const forms = TAPS.map((tap) =>
      screen.getByRole("button", { name: tap.label }).closest("form"),
    );
    expect(
      forms.map(
        (form) => form?.querySelector('[aria-hidden="true"]:last-child')?.textContent ?? "",
      ),
    ).toEqual(["→", "↔", "→", "→", ""]);
    for (const tap of TAPS) {
      expect(screen.getByRole("button", { name: tap.label })).toBeEnabled();
    }
  });

  it("carries no drawing, no coral and no motion", () => {
    const every: StageStripFacts = {
      recordedLine: "Keiko Tanaka · 7:04 AM",
      earlyLine: "Saved early; shows from Saturday.",
      homeNotCounted: 2,
      rollCallOpen: {
        line: "2 people not marked after dive 2.",
        href: "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=after_dive_2",
        planHref: "/shop/blue-mantis/trips/trip-1?view=edit#dives",
      },
    };
    const drawn: string[] = [];
    for (const current of [null, ...TAPS.map((tap) => tap.stage)]) {
      const { container, unmount } = renderStaff(
        <StageStrip action={noop} {...every} current={current} />,
      );
      if (current !== "home") fireEvent.click(screen.getByRole("button", { name: "Home" }));
      if (current !== "home")
        expect(
          screen.getByRole("button", { name: staff("manifest.stage.homeConfirm") }),
        ).toBeVisible();
      expect(container.querySelectorAll("svg, img, canvas")).toHaveLength(0);
      for (const element of Array.from(container.querySelectorAll("[class]"))) {
        drawn.push(...(element.getAttribute("class") ?? "").split(/\s+/));
      }
      unmount();
    }
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.filter((token) => /accent/.test(token))).toEqual([]);
    expect(drawn.filter((token) => /animate-|boat-leaves|settle-in|rise-in/.test(token))).toEqual(
      [],
    );
  });

  it("says a refused tap in a toast that arrives still", async () => {
    const refuse = async () => ({ ok: false, reason: "error" }) as const;
    renderStaff(<StageStrip action={refuse} current="boarding" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Underway" }));
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(REFUSAL);
    expect(alert.className).not.toMatch(/animate-|rise-in|toast-dismiss/);
  });
});

/**
 * **Paper keeps where the boat is** (K-141). The five buttons were the only
 * statement of the current stage, and the pressed one is a primary fill: print
 * strips every fill and kept its white label, so on the manifest print the
 * stage was a 75px hole the width of "Boarding", and the packets, which hide
 * every button, said nothing at all under the eyebrow. Paper is the Boat tab's
 * sheet now, and on it one line says the stage in the crew's own word
 * (`PrintedStage`); the strip itself is never printed.
 */
describe("the stage on paper", () => {
  it("prints the current stage as a word, with who said it", () => {
    renderStaff(
      <PrintedStage
        t={staffTranslator("en-US")}
        recordedLine="Keiko Tanaka · 7:04 AM"
        current="boarding"
      />,
    );
    const region = screen.getByRole("region", { name: staff("manifest.stage.legend") });
    expect(region).toHaveTextContent("Boarding");
    expect(region).toHaveTextContent("Keiko Tanaka · 7:04 AM");
    expect(region.querySelectorAll("button, form, input")).toHaveLength(0);
  });

  it("prints nothing, not even the heading, when nobody has said where the boat is", () => {
    const { container } = renderStaff(<PrintedStage t={staffTranslator("en-US")} current={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

/**
 * Batch 6, item 4: "Heading in" or "Home" while the last after-dive roll call
 * is open warns, with the one tap to it. The words stay pressable: a warning,
 * never a refusal.
 */
describe("StageStrip on the way home with a roll call open", () => {
  const open = {
    rollCallOpen: {
      line: "2 people not marked after dive 2.",
      href: "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=after_dive_2",
    },
  };

  it("says who is unmarked and links straight to that roll call", () => {
    renderStaff(<StageStrip action={noop} {...open} current="heading_in" />);
    expect(screen.getByRole("status").textContent).toBe("2 people not marked after dive 2.");
    expect(screen.getByRole("link", { name: "Open roll call" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=after_dive_2",
    );
    for (const tap of TAPS) {
      expect(screen.getByRole("button", { name: tap.label })).toBeEnabled();
    }
  });

  it("offers the plan beside the roll call when the last dive was never counted", () => {
    renderStaff(
      <StageStrip
        action={noop}
        rollCallOpen={{
          ...open.rollCallOpen,
          line: "Dive 2 not counted. If it was called off, set the plan to 1 dive.",
          planHref: "/shop/blue-mantis/trips/trip-1?view=edit#dives",
        }}
        current="home"
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Dive 2 not counted. If it was called off, set the plan to 1 dive.",
    );
    expect(
      screen.getByRole("link", { name: staff("manifest.checkpointGap.setPlan") }),
    ).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-1?view=edit#dives");
    expect(screen.getByRole("link", { name: "Open roll call" })).toBeInTheDocument();
  });

  it("holds the line until the boat's word says the diving is over", () => {
    renderStaff(<StageStrip action={noop} {...open} current="surface" />);
    expect(screen.queryByText(/not marked/)).toBeNull();
  });
});

/**
 * **Home with the count open asks first, and never refuses**. The question names the count;
 * confirming records Home
 * all the same, and "Not yet" leaves the boat's word where it was.
 */
describe("StageStrip: Home with the last count open", () => {
  const confirming: StageStripFacts = {
    rollCallOpen: {
      line: "2 people not marked after dive 1.",
      href: "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=after_dive_1",
    },
  };

  function recording() {
    const said: string[] = [];
    const action = async (_prev: unknown, formData: FormData) => {
      said.push(String(formData.get("stage")));
      return { ok: true, rollCallOpen: true } as const;
    };
    return { said, action };
  }

  it("asks before Home, naming the count, and records nothing on the first tap", async () => {
    const { said, action } = recording();
    renderStaff(<StageStrip action={action} {...confirming} current="heading_in" />);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "2 people not marked after dive 1. Mark the boat home anyway?",
    );
    await act(async () => {});
    expect(said).toEqual([]);
  });

  it("records Home when the crew confirms: the crew's word stays final", async () => {
    const { said, action } = recording();
    renderStaff(<StageStrip action={action} {...confirming} current="heading_in" />);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: staff("manifest.stage.homeConfirm") }));
    });
    await waitFor(() => expect(said).toEqual(["home"]));
  });

  it("records nothing when the crew says not yet", async () => {
    const { said, action } = recording();
    renderStaff(<StageStrip action={action} {...confirming} current="heading_in" />);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {});
    expect(said).toEqual([]);
  });

  it("taps Home straight through when everyone is counted", async () => {
    const { said, action } = recording();
    renderStaff(<StageStrip action={action} current="heading_in" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
    });
    await waitFor(() => expect(said).toEqual(["home"]));
  });

  it("says what the Home tap recorded beside the pressed word", () => {
    renderStaff(<StageStrip action={noop} homeNotCounted={2} current="home" />);
    expect(screen.getByText("Home was said with 2 people not counted")).toBeInTheDocument();
  });
});
