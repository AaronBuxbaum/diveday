// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonClass } from "./button";
import {
  ChoiceFieldset,
  ChoicePill,
  ChoiceRow,
  choiceClass,
  controlClass,
  DateField,
  Field,
  legendClass,
  PriceField,
  radioClass,
  radioRingClass,
  SearchField,
  textareaClassFor,
} from "./form";

afterEach(cleanup);

const COPY = { typedAs: "typed as \u201c{raw}\u201d" };

/**
 * The two halves of "a refusal belongs where the work is": `Field`'s `error`
 * puts it on the control, `FormStatus` puts it in the action row. Both are
 * wired for assistive tech, which is the part a screenshot cannot check.
 */
describe("SearchField", () => {
  it("is a named searchbox with the magnifier inset and no caption or button", () => {
    const { container } = render(
      <SearchField id="site-search" name="q" label="Find a site" placeholder="Name or location" />,
    );
    const box = screen.getByRole("searchbox", { name: "Find a site" });
    // The name is there for a screen reader and nowhere else: the glyph and
    // the placeholder already say "search" to a sighted reader.
    expect(screen.getByText("Find a site")).toHaveClass("sr-only");
    expect(box).toHaveAttribute("type", "search");
    expect(box).toHaveClass("ps-9");
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("passes every native prop through, so a surface never spells the box by hand", () => {
    render(
      <SearchField
        id="orders-search"
        name="q"
        label="Search orders"
        defaultValue="reef"
        data-hydrated="true"
      />,
    );
    const box = screen.getByRole("searchbox", { name: "Search orders" });
    expect(box).toHaveValue("reef");
    expect(box).toHaveAttribute("data-hydrated", "true");
    expect(box).toHaveAttribute("name", "q");
  });

  it("stands at the one 48px control height, level with an md button", () => {
    render(<SearchField id="orders-search" label="Search orders" />);
    const box = screen.getByRole("searchbox", { name: "Search orders" });
    expect(box).toHaveClass("min-h-12", "ps-9");
    expect(box).not.toHaveClass("min-h-11");
  });
});

/** The px a Tailwind spacing step names: `min-h-12` is 48, `py-2.5` is 10. */
function stepPx(tokens: string[], prefix: string): number {
  const token = tokens.find((one) => one.startsWith(prefix));
  expect(token, `${prefix}* in ${tokens.join(" ")}`).toBeDefined();
  return Number(token?.slice(prefix.length)) * 4;
}

/**
 * **Every text control is 48px**, level with an `md` button wherever it
 * stands. The pixel probe's `mismatched-controls` cluster on
 * 2026-09-25 found a 44px search box beside a 48px "Add diver" on seventeen
 * trip captures and the roster, and a 16px box beside a 14px "Go" or "Save"
 * wherever a row paired one with `sm`. A control's type is 16px and stays
 * there, so `md`, the one button rung with a 16px label, is what it can stand
 * level with; one control height makes that hold on every row by construction.
 */
describe("controlClass", () => {
  it("stands a control level with an md button, in height and in type", () => {
    const control = controlClass.split(/\s+/);
    const button = buttonClass().split(/\s+/);
    expect(control).toContain("min-h-12");
    expect(button).toContain("min-h-12");
    expect(control).not.toContain("min-h-11");
    expect(control).toContain("text-base");
    expect(button).toContain("text-base");
  });

  it("pads a 26px content box, so a control that does not center itself still sits centered", () => {
    // A text box centres its line at any height; a native file picker lays its
    // button at the top of the content box, so the padding is what centres it.
    const tokens = controlClass.split(/\s+/);
    const border = tokens.includes("border") ? 2 : 0;
    expect(stepPx(tokens, "min-h-") - 2 * stepPx(tokens, "py-") - border).toBe(26);
  });

  /**
   * A placeholder longer than its box was cut mid-word at the padding edge:
   * "…along the c" at 390 on the dive-site editor (K-129). The ellipsis says
   * there is more; a cut says the box is broken.
   */
  it("ends an overlong placeholder in an ellipsis", () => {
    expect(controlClass.split(/\s+/)).toContain("placeholder-shown:text-ellipsis");
  });

  it("spells its height and padding once, so nothing is left to stylesheet order", () => {
    const tokens = controlClass.split(/\s+/);
    expect(tokens.filter((one) => one.startsWith("min-h-"))).toHaveLength(1);
    expect(tokens.filter((one) => one.startsWith("py-"))).toHaveLength(1);
  });
});

/**
 * **A textarea grows with what is in it.** Every textarea picked a fixed
 * `rows` for a typical value, so a longer one scrolled inside its box and its
 * next line showed as a sliver on the bottom border: the course FAQ answer
 * (1,200 characters, three rows) with a fourth line's ink 2px above the
 * border at 390, the seasons notes (280 characters, two rows) with a third
 * line's ascenders on it (K-46). `field-sizing: content` grows the box; the
 * minimum keeps today's rows, so an empty box is no smaller than it was.
 */
describe("textareaClassFor", () => {
  it("grows with its content and never stands shorter than its rows", () => {
    const tokens = textareaClassFor(3).split(/\s+/);
    expect(tokens).toContain("field-sizing-content");
    // Three lines of the box's own line-height, and py-2 (16px) plus the
    // border (2px) around them.
    expect(tokens).toContain("min-h-[calc(3lh+1.125rem)]");
    expect(textareaClassFor(2).split(/\s+/)).toContain("min-h-[calc(2lh+1.125rem)]");
  });

  /**
   * **It grows down, never across.** `field-sizing: content` sizes both axes,
   * so a textarea's min-content width became its longest unbroken run: the
   * embed snippet's `src="https://…/embed.js">` is 337px with its padding,
   * `Field`'s control column took it, and the settings page ran 13px past a
   * 360px phone (settings-embed). Inline-size containment keeps the width the
   * column's and leaves only the height to the text.
   */
  it("grows only its height with its content, never its width", () => {
    for (const rows of [2, 3, 4, 6, 8, 14] as const) {
      const tokens = textareaClassFor(rows).split(/\s+/);
      expect(tokens).toContain("field-sizing-content");
      expect(tokens).toContain("contain-inline-size");
    }
  });

  it("is the control's body, and spells one minimum height and one padding", () => {
    const tokens = textareaClassFor(4).split(/\s+/);
    // Everything but the box's height and its padding: a textarea's height is
    // its rows, and its `py-2` is what `textareaMinHeight` counts.
    const body = controlClass
      .split(/\s+/)
      .filter((token) => !token.startsWith("min-h-") && !token.startsWith("py-"));
    for (const shared of body) expect(tokens).toContain(shared);
    expect(tokens).toContain("py-2");
    expect(tokens.filter((token) => token.startsWith("min-h-"))).toHaveLength(1);
    expect(tokens.filter((token) => token.startsWith("py-"))).toHaveLength(1);
  });

  /**
   * **It grows to a screenful and no further.** Unbounded, the waiver editor
   * (14 rows, 12,000 characters allowed) opens on the default release, about
   * 5,700 characters, and grew to roughly 80 lines at 1280 — Publish and the
   * materiality choice a thousand pixels below where they sat under a 14-row
   * box; the course overview did the same (K-46 review). Past 60% of the
   * viewport's height the box scrolls, which is still more of the text than
   * the fixed rows showed. A minimum taller than the cap (14 rows on a short
   * landscape phone) wins, as CSS has it.
   */
  it("stops growing at a screenful, and scrolls past it", () => {
    for (const rows of [2, 3, 4, 6, 8, 14] as const) {
      const tokens = textareaClassFor(rows).split(/\s+/);
      expect(tokens).toContain("max-h-[60svh]");
      expect(tokens.filter((token) => token.startsWith("max-h-"))).toHaveLength(1);
    }
  });
});

describe("DateField", () => {
  it("is a date input the label reaches through its positioning wrapper", () => {
    // The wrapper is the whole reason this needs a test: `Field` clones the
    // minted id onto `children`, and a wrapper that swallowed it would leave
    // the label pointing at an id nothing carries. Every e2e spec that fills
    // a date does it `getByLabel`, and would find this out as a timeout.
    render(
      <Field label="First-choice date">
        <DateField name="preferredDate" />
      </Field>,
    );
    const box = screen.getByLabelText("First-choice date");
    expect(box).toHaveAttribute("type", "date");
    expect(box).toHaveAttribute("name", "preferredDate");
  });

  it("marks a required date the same way every other control is marked", () => {
    // Goes red exactly when `DateField` is dropped from `Field`'s `isControl`
    // set, which is otherwise a silent regression across thirteen fields.
    render(
      <Field label="Sails on">
        <DateField name="startsOn" required />
      </Field>,
    );
    expect(screen.getByText("*")).toBeInTheDocument();
    expect(screen.getByLabelText("Sails on")).toBeRequired();
  });

  it("carries the field's description and error onto the input, not the wrapper", () => {
    render(
      <Field
        label="Serviced on"
        description="The last time it went to the bench"
        error="Not a date"
      >
        <DateField name="servicedOn" />
      </Field>,
    );
    const box = screen.getByLabelText("Serviced on");
    expect(box).toHaveAccessibleDescription(/last time it went to the bench/);
    expect(box).toHaveAccessibleDescription(/Not a date/);
    expect(box).toHaveAttribute("aria-invalid", "true");
  });

  it("hides the platform indicator by opacity, never by display", () => {
    // `display: none` would take Chromium's picker tap target away with the
    // pixels and leave our glyph looking live and doing nothing. Hidden by
    // opacity it stays in the layout underneath, which is what `pe-9` and the
    // glyph's `end-3` are sized against.
    const { container } = render(<DateField name="on" />);
    const box = screen.getByDisplayValue("");
    expect(box.className).toContain("[&::-webkit-calendar-picker-indicator]:opacity-0");
    expect(box.className).not.toContain("calendar-picker-indicator]:hidden");
    expect(box).toHaveClass("pe-9");
    const glyph = container.querySelector("svg");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(glyph).toHaveClass("pointer-events-none");
  });

  /**
   * **Every temporal box wears the house glyph, not only a date.** A month,
   * time or date-and-time box kept the platform's solid black indicator,
   * further in than the date box's muted outline beside it, and iOS paints
   * nothing at all in an empty one. A time takes a clock.
   */
  it("draws the house glyph for a month, a time and a date-and-time as well", () => {
    for (const type of ["month", "time", "datetime-local"] as const) {
      const { container, unmount } = render(<DateField type={type} name="when" />);
      const box = container.querySelector("input");
      expect(box, type).toHaveAttribute("type", type);
      expect(box?.className, type).toContain("[&::-webkit-calendar-picker-indicator]:opacity-0");
      const glyph = container.querySelector("svg");
      expect(glyph, type).toHaveAttribute("aria-hidden", "true");
      // A clock for a time, a calendar for anything with a day or a month in it.
      expect(Boolean(glyph?.querySelector("circle")), type).toBe(type === "time");
      unmount();
    }
    const { container } = render(<DateField name="on" />);
    expect(container.querySelector("input")).toHaveAttribute("type", "date");
  });

  /**
   * **No glyph where there is no picker.** Safari and Firefox on a desk have
   * no month control: `type="month"` falls back to a text box reading
   * "2026-09", and a calendar glyph over it promises a picker that never
   * opens (K-54 review). A browser that downgrades the type reads it back as
   * `text`; the box says so, and the glyph and its inset go.
   */
  it("drops the glyph where the browser has no such control", () => {
    const real = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type");
    const spy = vi.spyOn(HTMLInputElement.prototype, "type", "get").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      return this.getAttribute("type") === "month" ? "text" : real?.get?.call(this);
    });
    try {
      const { container } = render(<DateField type="month" name="month" aria-label="Month" />);
      const box = screen.getByLabelText("Month");
      expect(box).toHaveAttribute("data-fallback");
      expect(box).toHaveClass("peer", "data-[fallback]:pe-3");
      expect(container.querySelector("svg")).toHaveClass("peer-data-[fallback]:hidden");
    } finally {
      spy.mockRestore();
    }
    render(<DateField type="month" name="month" aria-label="A month box that exists" />);
    expect(screen.getByLabelText("A month box that exists")).not.toHaveAttribute("data-fallback");
  });

  it("stands at the one 48px control height, whatever its type", () => {
    const { container } = render(
      <>
        <DateField type="month" name="month" />
        <DateField name="on" />
      </>,
    );
    for (const box of container.querySelectorAll("input")) {
      expect(box).toHaveClass("min-h-12", "pe-9");
      expect(box).not.toHaveClass("min-h-11");
    }
  });

  /**
   * **An empty date box looks empty.** A date input never matches
   * `::placeholder`, so an empty one drew its `mm/dd/yyyy` mask in the
   * input's own ink — `#1d1d1f`, the colour of the filled "How many divers: 1"
   * beside it — while the real placeholders on the form were `#88888c`
   * (schedule-off-season, took-a-call; K-69). The box says whether it is
   * empty, and the stylesheet paints the mask in the placeholder's colour.
   */
  it("says it is empty until it holds a date, as the person types", () => {
    render(<DateField name="preferredDate" aria-label="First-choice date" />);
    const box = screen.getByLabelText("First-choice date");
    expect(box).toHaveAttribute("data-empty");
    fireEvent.input(box, { target: { value: "2026-10-01" } });
    expect(box).not.toHaveAttribute("data-empty");
    fireEvent.input(box, { target: { value: "" } });
    expect(box).toHaveAttribute("data-empty");
  });

  /**
   * **A half-typed date is not an empty one.** A temporal box's value stays
   * "" until every segment is filled, so "09/dd/yyyy" still read as empty and
   * the typed "09" drew in the placeholder's grey (K-69 review). The mask
   * takes the ink while the box has focus (the stylesheet's `:not(:focus)`),
   * and a box left half-typed — `validity.badInput` — stops saying it is
   * empty.
   */
  it("stops calling a half-typed box empty once the person leaves it", () => {
    render(<DateField name="on" aria-label="On" />);
    const box = screen.getByLabelText("On");
    Object.defineProperty(box, "validity", { configurable: true, value: { badInput: true } });
    fireEvent.blur(box);
    expect(box).not.toHaveAttribute("data-empty");
    Object.defineProperty(box, "validity", { configurable: true, value: { badInput: false } });
    fireEvent.blur(box);
    expect(box).toHaveAttribute("data-empty");
  });

  it("reads a prefilled or controlled value, and follows a form reset", async () => {
    const { rerender } = render(
      <form>
        <DateField name="on" aria-label="On" defaultValue="2026-07-25" />
        <DateField name="at" aria-label="At" type="time" value="" onChange={() => {}} />
      </form>,
    );
    expect(screen.getByLabelText("On")).not.toHaveAttribute("data-empty");
    expect(screen.getByLabelText("At")).toHaveAttribute("data-empty");
    rerender(
      <form>
        <DateField name="on" aria-label="On" defaultValue="2026-07-25" />
        <DateField name="at" aria-label="At" type="time" value="07:30" onChange={() => {}} />
      </form>,
    );
    expect(screen.getByLabelText("At")).not.toHaveAttribute("data-empty");

    const on = screen.getByLabelText("On") as HTMLInputElement;
    fireEvent.input(on, { target: { value: "" } });
    expect(on).toHaveAttribute("data-empty");
    on.form?.reset();
    expect(on).toHaveValue("2026-07-25");
    await waitFor(() => expect(on).not.toHaveAttribute("data-empty"));
  });

  it("hands a caller's ref the box once, not again on every keystroke", () => {
    // The schedule builder focuses a date box through its ref; a ref handed
    // over again on each re-render would pull focus back on every one.
    const calls: (HTMLInputElement | null)[] = [];
    const focusOnMount = (node: HTMLInputElement | null) => {
      calls.push(node);
    };
    render(<DateField name="on" aria-label="On" ref={focusOnMount} />);
    const box = screen.getByLabelText("On");
    fireEvent.input(box, { target: { value: "2026-10-01" } });
    fireEvent.input(box, { target: { value: "" } });
    expect(calls).toEqual([box]);
  });

  it("passes every native prop through, including a callback ref", () => {
    // The schedule builder focuses a date box on mount; a wrapper that ate the
    // ref would break that with nothing failing.
    let focused: HTMLInputElement | null = null;
    render(
      <DateField
        name="on"
        defaultValue="2026-07-25"
        min="2026-07-01"
        max="2026-08-31"
        className="tabular-nums"
        ref={(node) => {
          focused = node;
        }}
      />,
    );
    const box = screen.getByDisplayValue("2026-07-25");
    expect(box).toHaveAttribute("min", "2026-07-01");
    expect(box).toHaveAttribute("max", "2026-08-31");
    expect(box).toHaveClass("tabular-nums");
    expect(focused).toBe(box);
  });
});

/**
 * **One currency symbol, and the box on its caption's edge.** PriceField used
 * to print the symbol in a prefix beside a money box that already settles to
 * "$45", so a price read "$ $45", and the prefix pushed the box 17px right of
 * its label where every other control starts on its own (settings-payments at
 * 1280: prefix ink 450–456, box border at 466, caption at 449; K-90).
 */
describe("PriceField", () => {
  it("prints the symbol once, in the box, with the box as the field's own control", () => {
    render(
      <PriceField
        id="price"
        name="priceCents"
        label="Price"
        cents={4500}
        currency="USD"
        locale="en-US"
        copy={COPY}
      />,
    );
    const box = screen.getByLabelText("Price");
    expect(box).toHaveValue("$45");
    // Field's control slot holds the forgiving box itself — no prefix span, no
    // flex row beside it.
    const slot = box.closest("span.grid");
    expect(slot?.textContent).not.toMatch(/^\$/);
    expect(slot?.querySelectorAll("span.text-muted")).toHaveLength(0);
    expect(screen.queryByText("$")).toBeNull();
  });

  it("carries the symbol in an empty box's placeholder", () => {
    render(
      <PriceField
        name="depositCents"
        label="Deposit"
        cents={null}
        currency="EUR"
        locale="en-US"
        copy={COPY}
      />,
    );
    expect(screen.getByLabelText("Deposit")).toHaveAttribute("placeholder", "€");
  });
});

/**
 * **One checkbox, one radio, one row and one pill.** There was no shared
 * choice primitive, so each site drew its own: radios left at the platform's
 * 13px beside 16px checkboxes (waiver-active: radio ink 13×13 in its pill,
 * the page's checkbox 16×16), `size-4` boxes without `shrink-0` that squashed
 * beside a wrapped label, label rows with no 44px floor, and the bordered
 * answer pill spelled four ways (K-13).
 */
describe("ChoicePill and ChoiceRow", () => {
  it("draws the box at 16px and never lets a long label squash it", () => {
    expect(choiceClass.split(/\s+/)).toEqual(expect.arrayContaining(["size-4", "shrink-0"]));
  });

  it("puts a 16px radio in a 44px bordered pill, named by its words", () => {
    render(
      <ChoicePill type="radio" name="outcome" value="cleared" required>
        Cleared to dive
      </ChoicePill>,
    );
    const radio = screen.getByRole("radio", { name: "Cleared to dive" });
    expect(radio).toHaveAttribute("name", "outcome");
    expect(radio).toHaveAttribute("value", "cleared");
    expect(radio).toBeRequired();
    expect(radio).toHaveClass("size-4", "shrink-0");
    // The box centres on the first line of the words, however they wrap.
    expect(radio.parentElement).toHaveClass("h-lh", "items-center");
    const pill = radio.closest("label");
    expect(pill).toHaveClass(
      "min-h-11",
      "rounded-lg",
      "border",
      "px-4",
      "text-sm",
      "not-has-[input:checked]:hover:bg-surface-sunken",
    );
  });

  /**
   * **Chosen and focused never look alike**. The ring a focused
   * radio's pill wears is an outline; the chosen look is the pill's own 2px
   * edge, fill and heavier label, hung on the pill holding a *checked* input. A keyboard landing
   * on an unanswered "Yes" focuses it without checking it, so that pill must
   * not match what the chosen look reads, and the answered "No" must.
   */
  it("gives the chosen pill its own edge and fill, which a focused unchosen pill does not match", () => {
    render(
      <>
        <ChoicePill type="radio" name="asthma" value="yes" size="md">
          Yes
        </ChoicePill>
        <ChoicePill type="radio" name="asthma" value="no" size="md" defaultChecked>
          No
        </ChoicePill>
        <ChoicePill type="checkbox" name="roles" value="captain" defaultChecked>
          Captain
        </ChoicePill>
      </>,
    );
    const yes = screen.getByRole("radio", { name: "Yes" });
    const no = screen.getByRole("radio", { name: "No" });
    act(() => yes.focus());
    expect(yes).toHaveFocus();
    expect(yes).not.toBeChecked();

    // A 2px edge without moving a pixel (the 1px border plus a 1px inset
    // ring), the tint, and a heavier label: answered reads with no colour.
    const chosen = [
      "has-[input:checked]:border-primary",
      "has-[input:checked]:inset-ring",
      "has-[input:checked]:inset-ring-primary",
      "has-[input:checked]:bg-primary-tint",
      "has-[input:checked]:font-semibold",
    ];
    for (const box of [yes, no, screen.getByRole("checkbox", { name: "Captain" })]) {
      const pill = box.closest("label");
      expect(pill).toHaveClass(...chosen);
      // The chosen look is inside the pill, never an outline round it: the
      // outline is the focus ring's.
      for (const token of pill?.className.split(/\s+/) ?? []) {
        if (token.startsWith("has-[input:checked]"))
          expect(token).not.toMatch(/outline|focus-ring|:ring/);
      }
    }
    // What the variant reads: the pill holds a checked input.
    expect(yes.closest("label")?.querySelector("input:checked")).toBeNull();
    expect(no.closest("label")?.querySelector("input:checked")).toBe(no);
    expect(yes.closest("label")).toHaveClass(radioRingClass);
  });

  /**
   * **A radio's ring is on its pill or row, a checkbox's on itself.** A
   * native radio's border-radius computes 0 however it is asked, so the global
   * ring drew a square round a round dot. The radio switches its own
   * outline off and the rounded box round it draws the ring. The rendered
   * shape is asked of a real browser in e2e/waivers.spec.ts; this pins which
   * element carries which class.
   */
  it("rings a radio's pill, a radio row, and a radio pill with an aside, and leaves checkboxes alone", () => {
    render(
      <>
        <ChoicePill type="radio" name="q" value="yes">
          Yes
        </ChoicePill>
        <ChoiceRow type="radio" name="help" value="none">
          Nothing
        </ChoiceRow>
        <ChoicePill type="radio" name="suit" value="dry" aside={<button type="button">?</button>}>
          Drysuit
        </ChoicePill>
        <ChoicePill type="checkbox" name="roles" value="captain">
          Captain
        </ChoicePill>
        <ChoiceRow type="checkbox" name="agree" value="on">
          I agree
        </ChoiceRow>
      </>,
    );
    expect(radioClass.split(/\s+/)).toEqual([
      ...choiceClass.split(/\s+/),
      "focus-visible:outline-none",
    ]);
    for (const name of ["Yes", "Nothing", "Drysuit"]) {
      const radio = screen.getByRole("radio", { name });
      expect(radio).toHaveClass("focus-visible:outline-none");
    }
    expect(screen.getByRole("radio", { name: "Yes" }).closest("label")).toHaveClass(
      radioRingClass,
      "rounded-lg",
    );
    // A row has no corner of its own: it takes one, and room either side for
    // the ring, handed back so its box stays on the column.
    expect(screen.getByRole("radio", { name: "Nothing" }).closest("label")).toHaveClass(
      radioRingClass,
      "rounded-lg",
      "-mx-2",
      "px-2",
    );
    // The aside's pill is the bordered div; its label sits inside the borders.
    const drysuit = screen.getByRole("radio", { name: "Drysuit" });
    expect(drysuit.closest("label")).not.toHaveClass(radioRingClass);
    expect(drysuit.closest("label")?.parentElement).toHaveClass(radioRingClass, "rounded-lg");
    for (const name of ["Captain", "I agree"]) {
      const box = screen.getByRole("checkbox", { name });
      expect(box).not.toHaveClass("focus-visible:outline-none");
      expect(box.closest("label")).not.toHaveClass(radioRingClass);
    }
  });

  it("sets a diver-facing pill's words at 16px when asked", () => {
    render(
      <ChoicePill type="radio" name="q1" value="yes" size="md">
        Yes
      </ChoicePill>,
    );
    const pill = screen.getByRole("radio", { name: "Yes" }).closest("label");
    expect(pill).toHaveClass("text-base");
    expect(pill).not.toHaveClass("text-sm");
  });

  /**
   * **A pill with something beside its words keeps one box column.** A rental
   * item carries an explainer and a price, which must stay outside the label
   * (a label's text is the box's name, and a click on a button inside one
   * toggles the box). Those pills were a bordered `<div>` around a label,
   * spelled by hand at `pl-3 gap-3` beside the nitrox `ChoicePill`'s `px-4
   * gap-x-2`, so the boxes in one form stood 4px apart and only one pill had
   * the fill and the hover (RentalFitForm, K-13 review).
   */
  it("keeps an aside outside the label, with the box where a plain pill puts it", () => {
    render(
      <ChoicePill
        type="checkbox"
        name="fins"
        checked={false}
        onChange={() => {}}
        aside={
          <>
            <button type="button">What are fins?</button>
            <span>$8</span>
          </>
        }
      >
        Fins
      </ChoicePill>,
    );
    const box = screen.getByRole("checkbox", { name: "Fins" });
    expect(box).toHaveAttribute("name", "fins");
    expect(box).toHaveClass("size-4", "shrink-0");
    const label = box.closest("label");
    expect(label).not.toContainElement(screen.getByRole("button", { name: "What are fins?" }));
    expect(label).not.toHaveTextContent("$8");
    // The box's inset and the words' gap are the plain pill's.
    expect(label).toHaveClass("ps-4", "gap-x-2", "flex-1");
    const pill = label?.parentElement;
    expect(pill).toHaveClass(
      "min-h-11",
      "rounded-lg",
      "border",
      "bg-surface",
      "pe-4",
      "text-sm",
      "not-has-[input:checked]:hover:bg-surface-sunken",
    );
    expect(pill).toContainElement(screen.getByRole("button", { name: "What are fins?" }));
  });

  /**
   * **The label beside an aside is a 44px target, not 42.** It stretches to
   * the pill's line (`self-stretch`), and the line is the pill's content box:
   * `min-h-11` less its two 1px borders. So the label was 42px, and every
   * rental and nitrox box in the booking's gear step fell back to its own
   * 16px square as a target (the pixel probe, thread-prep-current-step: eight
   * `size-4` flags where there had been none). A stretched item's margin box
   * is the line's, so `-my-px` hands the label the pill's whole 44px.
   */
  it("stretches the label over the pill's borders, so its target is the pill's 44px", () => {
    render(
      <ChoicePill type="checkbox" name="mask" aside={<span>$6</span>}>
        Mask
      </ChoicePill>,
    );
    const label = screen.getByRole("checkbox", { name: "Mask" }).closest("label");
    const pill = label?.parentElement;
    // The pill's floor is its border box: 44px, 1px of border top and bottom.
    expect(pill).toHaveClass("min-h-11", "border");
    expect(pill?.className).not.toMatch(/(^|\s)border-[xytb]?-?\d/);
    // The label fills that line and reaches 1px past it each way: 42 + 2.
    expect(label).toHaveClass("self-stretch", "-my-px");
    expect(label?.className).not.toMatch(/(^|\s)(min-h-|h-|my-|mt-|mb-)/);
  });

  it("puts a 16px checkbox on the first line of a 44px row, and passes every input prop", () => {
    let node: HTMLInputElement | null = null;
    render(
      <ChoiceRow
        type="checkbox"
        id="acknowledged"
        name="acknowledged"
        value="on"
        defaultChecked
        aria-describedby="acknowledged-error"
        aria-invalid="true"
        required
        className="text-base"
        ref={(input) => {
          node = input;
        }}
      >
        I have read and agree to the release above, which runs to several lines.
      </ChoiceRow>,
    );
    const box = screen.getByRole("checkbox", { name: /I have read and agree/ });
    expect(box).toBeChecked();
    expect(box).toHaveAttribute("id", "acknowledged");
    // The waiver's refusal wiring rides on these: a refused agreement is
    // announced as invalid and pointed at its message, and stays required.
    expect(box).toHaveAttribute("aria-describedby", "acknowledged-error");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box).toBeRequired();
    expect(box).toHaveClass("size-4", "shrink-0");
    expect(box.parentElement).toHaveClass("h-lh", "items-center");
    expect(box.closest("label")).toHaveClass("min-h-11", "items-start", "text-base");
    expect(node).toBe(box);
  });

  it("never leaves the last word of a row's words alone on its line", () => {
    // A row's words are a sentence — a waiver's agreement, a readiness answer
    // — set in a `<span>`, which the app's pretty wrap for running text does
    // not reach: the guardian's agreement ended "…as far as I / know." at 390
    // (waiver-guardian, K-534).
    render(
      <ChoiceRow type="checkbox" name="guardianAcknowledged">
        The health answers above are complete and accurate as far as I know.
      </ChoiceRow>,
    );
    const words = screen.getByText(/as far as I know/);
    expect(words.tagName).toBe("SPAN");
    expect(words).toHaveClass("text-pretty");
  });

  /**
   * **A row that ends its box sinks the half of its target nobody sees.** A
   * one-line row is a 24px line centred in 44px, so 10px of target sits under
   * its words; last in a card, that adds to the card's padding, and the
   * waiver's signer card read 30px above its heading and 37px under "…agree to
   * it." (waiver-guardian 1280, K-493). A negative margin alone would be wrong
   * the moment the words wrap, when there is no unseen half to give back — on
   * a phone, or in Spanish. So the unseen half becomes padding under the
   * words, `(44px − 1lh) / 2`, handed back as an equal negative margin, and
   * the words sit at the box's end: one line lands where centring put it,
   * several lines stand where they did, and either way the box's layout ends
   * at the words' last line while the target keeps its 44px. Only while the
   * row is its box's last child: a refusal rendered under it takes the room
   * back.
   */
  it("outdents only on request, and only while it is the last thing in its box", () => {
    const outdent = [
      "last:content-end",
      "last:pb-[calc((--spacing(11)-1lh)/2)]",
      "last:-mb-[calc((--spacing(11)-1lh)/2)]",
    ];
    const { rerender } = render(
      <ChoiceRow type="checkbox" name="acknowledged" outdent="block-end" className="text-base">
        I agree.
      </ChoiceRow>,
    );
    const label = () => screen.getByRole("checkbox", { name: "I agree." }).closest("label");
    expect(label()).toHaveClass("min-h-11", "content-center", ...outdent);
    rerender(
      <ChoiceRow type="checkbox" name="acknowledged" className="text-base">
        I agree.
      </ChoiceRow>,
    );
    for (const token of outdent) expect(label()).not.toHaveClass(token);
  });
});

/**
 * **A group of choices is captioned the way a field is.** A `Field` puts 4px
 * between its caption and its control; hand-rolled legends put 8px (`mb-2`,
 * `mt-2`), so on one page "Catch Hook URL" sat 9px above its box and "Events
 * to send" 13px above its pills, and on the call form "What they wanted" sat
 * 4px further from its choices than every caption around it (K-72).
 */
describe("ChoiceFieldset", () => {
  it("captions its choices like a field: text-sm, then 4px, then the body", () => {
    render(
      <ChoiceFieldset legend="Events to send" bodyClassName="grid gap-2 sm:grid-cols-3">
        <ChoicePill type="checkbox" name="eventType" value="booking.created">
          Booking made
        </ChoicePill>
      </ChoiceFieldset>,
    );
    const group = screen.getByRole("group", { name: "Events to send" });
    const legend = group.querySelector("legend");
    expect(legend).toHaveClass("text-sm", "font-medium");
    expect(legend?.className).not.toMatch(/\bm[bty]?-/);
    const body = legend?.nextElementSibling;
    expect(body).toHaveClass("mt-1", "grid", "gap-2");
    expect(body?.className.split(/\s+/).filter((token) => /^-?m[tbyxse]?-/.test(token))).toEqual([
      "mt-1",
    ]);
    expect(screen.getByRole("checkbox", { name: "Booking made" })).toBeInTheDocument();
  });

  it("marks a required group the way Field marks a required control, outside its name", () => {
    render(
      <ChoiceFieldset legend="Outcome" required className="mt-6">
        <ChoicePill type="radio" name="outcome" value="cleared" required>
          Cleared
        </ChoicePill>
      </ChoiceFieldset>,
    );
    const group = screen.getByRole("group", { name: "Outcome" });
    expect(group).toHaveClass("mt-6");
    expect(screen.getByText("*")).toHaveAttribute("aria-hidden", "true");
  });

  it("sets a hint after its legend the way Field sets one after its caption", () => {
    render(
      <ChoiceFieldset legend="Badges" hint="(optional)">
        <ChoiceRow type="checkbox" name="badge" value="padi">
          PADI 5 Star
        </ChoiceRow>
      </ChoiceFieldset>,
    );
    // jsdom's name computation drops the hint's leading space; a browser keeps it.
    const group = screen.getByRole("group", { name: /^Badges\s*\(optional\)$/ });
    const hint = group.querySelector("legend > span");
    expect(hint).toHaveClass("font-normal", "text-muted");
    expect(hint).toHaveTextContent("(optional)");
  });

  it("passes the fieldset's own props through, so a group can listen and be disabled", () => {
    render(
      <ChoiceFieldset legend="Departure" disabled data-testid="departure">
        <ChoicePill type="radio" name="tripId" value="t1">
          Saturday
        </ChoicePill>
      </ChoiceFieldset>,
    );
    expect(screen.getByTestId("departure")).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Saturday" })).toBeDisabled();
  });
});

it("keeps the shared legend notch aligned", () => {
  expect(legendClass).toBe("-ms-1 px-1");
});
