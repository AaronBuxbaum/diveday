// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ForgivingInput } from "./ForgivingInput";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  Field,
  FieldActions,
  FieldGrid,
  FormStatus,
  StickyFormActions,
} from "./form";
import { Select } from "./Select";

afterEach(cleanup);

const COPY = { typedAs: "typed as \u201c{raw}\u201d" };

describe("Field error", () => {
  it("renders nothing and wires nothing when the field is fine", () => {
    render(
      <Field label="Name">
        <input name="name" className={controlClass} />
      </Field>,
    );
    const input = screen.getByLabelText("Name");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("announces the refusal and points the control at it", () => {
    render(
      <Field label="Name" error="Give the site a name.">
        <input name="name" className={controlClass} />
      </Field>,
    );
    const input = screen.getByLabelText("Name");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Give the site a name.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    // The message is *the* description of the control, not a sibling a screen
    // reader has to be told about separately.
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
  });

  /**
   * A description can be a component that has nothing to say yet: the
   * onboarding form's storefront link says nothing until there is a slug to
   * show. Its slot rendered anyway, empty, and still took the body's 4px gap
   * under the control (the pixel probe, onboard). The slot stays mounted, so
   * `aria-describedby` keeps a target, and hides itself while it is empty.
   */
  it("keeps a description that renders nothing out of the field's column", () => {
    function NothingYet() {
      return null;
    }
    render(
      <Field label="Shop link" description={<NothingYet />}>
        <input name="shopSlug" />
      </Field>,
    );
    const input = screen.getByLabelText("Shop link");
    const description = document.getElementById(`${input.id}-description`);
    expect(description).toBeEmptyDOMElement();
    expect(description).toHaveClass("empty:hidden");
  });

  it("keeps the helper description alongside the refusal", () => {
    render(
      <Field label="Depth" description="Meters, to the nearest meter." error="Too deep.">
        <input name="depth" className={controlClass} />
      </Field>,
    );
    const input = screen.getByLabelText("Depth");
    const described = input.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described).toHaveLength(2);
    expect(screen.getByText("Meters, to the nearest meter.").id).toBe(described[0]);
    expect(screen.getByRole("alert").id).toBe(described[1]);
  });

  it("never clears an aria-invalid the caller set itself", () => {
    render(
      <Field label="Email">
        <input name="email" aria-invalid="true" className={controlClass} />
      </Field>,
    );
    expect(screen.getByLabelText("Email")).toHaveAttribute("aria-invalid", "true");
  });

  it("merges with an aria-describedby the caller already set", () => {
    render(
      <Field label="Code" error="Already taken.">
        <input name="code" aria-describedby="house-rules" className={controlClass} />
      </Field>,
    );
    const described =
      screen.getByLabelText("Code").getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described[0]).toBe("house-rules");
    expect(described).toContain(screen.getByRole("alert").id);
  });

  it("still shows the refusal for a field wrapping something other than one control", () => {
    render(
      <Field label="Price" error="Enter a price.">
        <div>
          <span>$</span>
          <input name="price" className={controlClass} />
        </div>
      </Field>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price.");
  });
});

/**
 * A child that is not a native control has no id to clone onto, so its caption names it as a
 * group, or by `htmlFor` when the caller names the one control inside. Never by wrapping:
 * `ImageFileInput` is a label around a file input, and one label inside another is invalid.
 */
describe("Field around a child that labels itself", () => {
  it("names a plain composite child as a group, and wraps nothing in a label", () => {
    const { container } = render(
      <Field label="Party">
        <div>
          <input name="party" className={controlClass} />
        </div>
      </Field>,
    );
    expect(container.querySelector("label")).toBeNull();
    const group = screen.getByRole("group", { name: "Party" });
    expect(within(group).getByRole("textbox")).toHaveAttribute("name", "party");
  });

  it("keeps a unit and what stands below out of the control's name", () => {
    render(
      <Field label="Seats" suffix="divers" below={<p>Counts the crew too.</p>}>
        <input name="seats" />
      </Field>,
    );
    const box = screen.getByRole("textbox", { name: "Seats" });
    expect(box).toHaveAttribute("name", "seats");
    expect(screen.getByText("divers").closest("label")).toBeNull();
    expect(screen.getByText("Counts the crew too.")).toBeInTheDocument();
  });

  it("stops wrapping once the caller names the control, leaving one label to nest inside", () => {
    const { container } = render(
      <Field label="Map image" htmlFor="map-image">
        <label>
          Choose a photo
          <input id="map-image" type="file" name="mapImage" className="sr-only" />
        </label>
      </Field>,
    );
    // No label with a label inside it: the caption is a sibling of the child.
    expect(container.querySelector("label label")).toBeNull();
    // And it still names the control — both labels do, caption first.
    expect(screen.getByLabelText(/Map image/)).toHaveAttribute("name", "mapImage");
  });

  /**
   * A pair of radios beside a select in a two-column `FieldGrid` (the embed
   * generator's look) is a group, not one control, and wrapped in the
   * caption's label the caption labelled the first radio: its name was the
   * caption and its own words together, and a click on "Look" chose it (K-13
   * review). A `<fieldset>`'s rendered legend sits in the box's border, outside
   * any subgrid, so it cannot keep the row's caption line; `group` names the
   * body by id instead and wraps nothing.
   */
  it("names a group of self-labeled controls by id, keeping the field's two rows", () => {
    const { container } = render(
      <Field label="Look" hint="Reads your page" group>
        <div>
          <label>
            <input type="radio" name="look" value="site" />
            Your site
          </label>
          <label>
            <input type="radio" name="look" value="light" />
            DiveDay
          </label>
        </div>
      </Field>,
    );
    expect(container.querySelector("label label")).toBeNull();
    const group = screen.getByRole("group", { name: /^Look\s*Reads your page$/ });
    expect(group).toHaveClass("row-span-2", "grid", "grid-rows-subgrid", "gap-y-1");
    expect(group.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    // Each radio is named by its own words and nothing else.
    expect(screen.getByRole("radio", { name: "Your site" })).toHaveAttribute("value", "site");
    // The caption is not a label, so a click on it chooses nothing.
    expect(within(group).getByText("Look").closest("label")).toBeNull();
  });

  it("marks a required group with the asterisk, outside the group's name", () => {
    render(
      <Field label="Do you run a boat?" group required>
        <div>
          <label>
            <input type="radio" name="boat" value="yes" required />
            Yes
          </label>
        </div>
      </Field>,
    );
    const group = screen.getByRole("group", { name: "Do you run a boat?" });
    const marker = within(group).getByText("*", { exact: false });
    expect(marker).toHaveAttribute("aria-hidden", "true");
    expect(marker).toHaveClass("text-danger");
  });

  it("marks no group that is not said to be required, and none when told not to", () => {
    const { rerender } = render(
      <Field label="Look" group>
        <div />
      </Field>,
    );
    expect(screen.getByRole("group", { name: "Look" }).textContent).not.toContain("*");
    rerender(
      <Field label="Look" group required markRequired={false}>
        <div />
      </Field>,
    );
    expect(screen.getByRole("group", { name: "Look" }).textContent).not.toContain("*");
  });

  it("describes a group by its description and its refusal", () => {
    render(
      <Field label="Look" group description="How the embed is colored" error="Pick one">
        <div>
          <label>
            <input type="radio" name="look" value="site" />
            Your site
          </label>
        </div>
      </Field>,
    );
    const group = screen.getByRole("group", { name: "Look" });
    expect(group).toHaveAccessibleDescription("How the embed is colored Pick one");
  });
});

describe("FormStatus", () => {
  it("renders nothing at rest, so an action row keeps its layout", () => {
    const { container } = render(
      <FieldActions>
        <button type="submit">Save</button>
        <FormStatus tone="danger">{undefined}</FormStatus>
      </FieldActions>,
    );
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });

  /**
   * **Two empty children are still empty.**
   *
   * The guard was `if (!children)`, which held only while every caller passed
   * exactly one expression. `{undefined}` is falsy; `{undefined}{null}` is an
   * *array*, and an array is truthy — so the waiver editor, which appended a
   * conditional link beside its banner, rendered a bare ✅ with no message on a
   * page at rest, and no test noticed.
   */
  it("still renders nothing when a caller passes several empty children", () => {
    const { container } = render(
      <FieldActions>
        <button type="submit">Save</button>
        <FormStatus tone="success">
          {undefined}
          {null}
          {false}
        </FormStatus>
      </FieldActions>,
    );
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });

  it("renders when one of several children has something to say", () => {
    render(
      <FormStatus tone="success">
        {undefined}
        {"Saved."}
      </FormStatus>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
  });

  it("gives a refusal role=alert so it interrupts", () => {
    render(<FormStatus tone="danger">That code is already in use.</FormStatus>);
    expect(screen.getByRole("alert")).toHaveTextContent("That code is already in use.");
  });

  it("gives a confirmation role=status so it does not", () => {
    render(<FormStatus tone="success">Saved.</FormStatus>);
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sits inside the form it belongs to", () => {
    // The whole point: the message is a descendant of the `<form>`, not a
    // sibling of the page header. This is the assertion the e2e specs mirror.
    const { container } = render(
      <FieldGrid as="form" columns={2}>
        <Field label="Name">
          <input name="name" className={controlClass} />
        </Field>
        <FieldActions>
          <button type="submit">Save</button>
          <FormStatus tone="danger">Give the site a name.</FormStatus>
        </FieldActions>
      </FieldGrid>,
    );
    const form = container.querySelector("form");
    expect(form?.contains(screen.getByRole("alert"))).toBe(true);
  });
});

describe("StickyFormActions", () => {
  it("rides the top of the phone tab bar, and the bottom edge where there is none", () => {
    const { container } = render(
      <StickyFormActions>
        <button type="submit">Save</button>
      </StickyFormActions>,
    );

    expect(container.firstElementChild).toHaveClass("sticky");
    // `--tabbar-h` is the staff tab bar's height below `lg` and 0 everywhere
    // else (ADR 20261001-logbook).
    expect(container.firstElementChild).toHaveClass("bottom-(--tabbar-h)");
  });

  /**
   * **Its rule meets an edge the form has.** Both callers sit in a `<main>`
   * padded `px-4 sm:px-6`, and from `lg` in the editor rail grid's form cell,
   * which has no padding at all. Bleeding `sm:-mx-5` ran the rule and fill
   * 408–1147 at 1280 against a column of 428–1127, 20px into the rail's
   * gutter, and stopped 4px short of both screen edges from 640 to 1023
   * (K-61). Full-bleed under `lg`, exactly the column from `lg` up.
   */
  it("bleeds to main's padding below lg and runs with the form column from lg", () => {
    const { container } = render(
      <StickyFormActions>
        <button type="submit">Save</button>
      </StickyFormActions>,
    );
    const bar = container.firstElementChild;
    expect(bar).toHaveClass("-mx-4", "px-4", "sm:-mx-6", "sm:px-6", "lg:mx-0", "lg:px-0");
    expect(bar).not.toHaveClass("sm:-mx-5");
    expect(bar).not.toHaveClass("sm:px-5");
  });

  /**
   * **A field Tab lands on, or a fragment a link jumps to, lands above the
   * bar.** The bar is 73px and 95% opaque, and nothing inset the scrollport
   * for it, so a field scrolled to the bottom edge sat under it whole: "Name *"
   * and its box at 757–817 under a bar at 771–845 (dive-site-far-station at
   * 390, K-01). The bar marks itself, and the stylesheet pads the viewport's
   * bottom by the bar's height only on a page that has one — the same `:has()`
   * shape as the chrome bar's top padding.
   */
  it("marks itself so the page's scrollport keeps focus clear of it", () => {
    const { container } = render(
      <StickyFormActions>
        <button type="submit">Save</button>
      </StickyFormActions>,
    );
    expect(container.firstElementChild).toHaveAttribute("data-sticky-actions");
  });

  /**
   * **The inset is the bar's real height, not its one-row height.** Both
   * callers put Save and an unsaved-changes sentence in the bar's wrapping
   * row, and at 390 the sentence wraps under Save whenever the form is dirty —
   * exactly while someone is tabbing through it — so the bar stands about
   * 105px, and a fixed 73px inset left a focused field about 32px under it
   * (K-01, review). The bar measures itself and tells the page.
   */
  it("insets the page by the bar's measured height, and follows it when its row wraps", () => {
    const fire: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          fire.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    let height = 73;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, 0, this.hasAttribute("data-sticky-actions") ? height : 0);
      });
    const root = document.documentElement;
    try {
      const { container, unmount } = render(
        <StickyFormActions>
          <button type="submit">Save</button>
        </StickyFormActions>,
      );
      expect(root.style.getPropertyValue("--sticky-actions-h")).toBe("73px");

      height = 105;
      act(() => {
        for (const callback of fire) callback();
      });
      expect(root.style.getPropertyValue("--sticky-actions-h")).toBe("105px");

      // The measuring leaf is not a flex item: an empty span in the bar's
      // gap-3 row would push Save 12px off its edge.
      expect(container.querySelector("[data-sticky-actions] > span")).toHaveAttribute("hidden");

      unmount();
      expect(root.style.getPropertyValue("--sticky-actions-h")).toBe("");
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

/**
 * **A caption never leaves its last word alone.** The fly-safe label wrapped
 * to "diving *" on a line of its own, 49px of a 329px column at 1280 and the
 * same at 390 (K-586). `text-pretty` balances the last lines, and it sits on
 * the caption row of every branch, because which branch a `Field` takes is its
 * child's business, not the caption's.
 */
describe("Field's caption wraps prettily", () => {
  it("on the control branch", () => {
    render(
      <Field label="Hours between repetitive dives">
        <input name="hours" required />
      </Field>,
    );
    expect(screen.getByText("Hours between repetitive dives").parentElement).toHaveClass(
      "text-pretty",
    );
  });

  it("on the htmlFor branch", () => {
    render(
      <Field label="Map image" htmlFor="map-image">
        <label>
          Choose a photo
          <input id="map-image" type="file" name="mapImage" className="sr-only" />
        </label>
      </Field>,
    );
    expect(screen.getByText("Map image").parentElement).toHaveClass("text-pretty");
  });

  it("on the group branch", () => {
    render(
      <Field label="Party">
        <div>
          <input name="party" />
        </div>
      </Field>,
    );
    expect(screen.getByText("Party").closest(".text-pretty")).not.toBeNull();
  });

  /**
   * `text-pretty` repairs a last line of one word, and after an ordinary space
   * the marker was a word of its own: "diving *" was two, and Chromium left it
   * alone on a caption's last line (K-586 review, at 1280 and 390). A no-break space makes the marker part of the last word.
   */
  it("binds the required marker to the caption's last word", () => {
    render(
      <>
        <Field label="Hours between repetitive dives">
          <input name="hours" required />
        </Field>
        <ChoiceFieldset legend="Outcome" required>
          <ChoicePill type="radio" name="outcome" value="cleared" required>
            Cleared
          </ChoicePill>
        </ChoiceFieldset>
      </>,
    );
    const markers = screen.getAllByText("*");
    expect(markers).toHaveLength(2);
    for (const marker of markers) expect(marker.textContent).toBe("\u00A0*");
  });
});

/**
 * `Field` derives the visible `*` from the control's own `required`, so a form
 * gets the marker for free and nobody has to remember it. `markRequired={false}`
 * is the one deliberate way out, for a form where every field is required and
 * the marker therefore distinguishes nothing.
 */
describe("Field's required marker", () => {
  it("marks a required control, since that is what tells it from an optional one", () => {
    render(
      <Field label="Subhead">
        <input name="subhead" required />
      </Field>,
    );
    expect(screen.getByText("*")).toBeInTheDocument();
  });

  it("marks a required forgiving box the same way, and labels it by id", () => {
    // A `ForgivingInput` is a component, not a native tag, and the fallback
    // branch it used to land in has no marker at all: the diver record's
    // "Full name" lost its `*` when the box became forgiving.
    render(
      <Field label="Full name">
        <ForgivingInput
          className={controlClass}
          kind="name"
          name="fullName"
          required
          locale="en-US"
          copy={COPY}
        />
      </Field>,
    );
    expect(screen.getByText("*")).toBeInTheDocument();
    const box = screen.getByLabelText("Full name");
    expect(box).toBeRequired();
    expect(box).toHaveAttribute("id");
    expect(box).not.toHaveAttribute("name");
  });

  it("leaves an optional control unmarked", () => {
    render(
      <Field label="Subhead">
        <input name="subhead" />
      </Field>,
    );
    expect(screen.queryByText("*")).not.toBeInTheDocument();
  });

  it("can be opted out of, for a form whose every field is required", () => {
    // The buddy panel's "Add to this team": one field, one submit button, and
    // two or three open teams put two or three red marks into a panel whose
    // only meaningful warning colour is the dissolve control.
    render(
      <Field label="Add to this team" markRequired={false}>
        <Select name="member" required />
      </Field>,
    );
    expect(screen.queryByText("*")).not.toBeInTheDocument();
  });

  it("opting out never relaxes the control itself — the server refusal is real", () => {
    render(
      <Field label="Add to this team" markRequired={false}>
        <Select name="member" required data-testid="member" />
      </Field>,
    );
    expect(screen.getByTestId("member")).toBeRequired();
  });
});

/**
 * Issue #1022. Under `cacheComponents`, a client-side navigation resumes a
 * prerendered shell beside streamed dynamic content — two render passes, each
 * starting React's server `useId` counter at 1 — so two `Field`s can be handed
 * the same generated id and `<label for>` then names the wrong control. Folding
 * the control's own `name` into the id separates every pair those two counters
 * can produce.
 *
 * jsdom renders one pass, so it cannot stage the collision itself; what it can
 * pin is the property the fix rests on — that the id carries the name, and that
 * the whole `label`/`aria-describedby` triple still points at the control.
 */
describe("Field id scoping", () => {
  it("folds the control's name into the generated id", () => {
    render(
      <Field label="Maximum depth" description="Metres.">
        <input name="maxDepthMeters" className={controlClass} />
      </Field>,
    );
    const input = screen.getByLabelText("Maximum depth");
    expect(input.id).toMatch(/-maxDepthMeters$/);
    // The description travels with it, so nothing is left pointing at the
    // unscoped id.
    expect(input.getAttribute("aria-describedby")).toBe(`${input.id}-description`);
  });

  it("gives two same-named controls ids that differ anyway", () => {
    render(
      <>
        <Field label="First note">
          <input name="note" className={controlClass} />
        </Field>
        <Field label="Second note">
          <input name="note" className={controlClass} />
        </Field>
      </>,
    );
    expect(screen.getByLabelText("First note").id).not.toBe(
      screen.getByLabelText("Second note").id,
    );
  });

  // A name may legally hold characters an id may not.
  it("does not put whitespace or brackets from a name into an id", () => {
    render(
      <Field label="Diver note">
        <input name="party[0].note text" className={controlClass} />
      </Field>,
    );
    const input = screen.getByLabelText("Diver note");
    expect(input.id).toMatch(/^[A-Za-z0-9_\-«»:]+$/);
    expect(input.id).toContain("party_0__note_text");
  });

  it("leaves a caller-supplied id alone", () => {
    render(
      <Field label="Name" htmlFor="chosen-by-the-caller">
        <input id="chosen-by-the-caller" name="name" className={controlClass} />
      </Field>,
    );
    expect(screen.getByLabelText("Name").id).toBe("chosen-by-the-caller");
  });
});
