// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";

afterEach(cleanup);

describe("DiverFileGroupDisclosure", () => {
  it("starts closed with the group's fact in the door", () => {
    render(
      <DiverFileGroupDisclosure id="gear" label="Gear and sizes" summary="BCD M · ML long · 38">
        <p>Gear rows</p>
      </DiverFileGroupDisclosure>,
    );

    const details = screen.getByTestId("diver-file-group-gear");
    expect(details).not.toHaveAttribute("open");
    expect(details.querySelector("summary")).toHaveTextContent(/gear and sizes/i);
    expect(screen.getByText("BCD M · ML long · 38")).toHaveClass("tabular-nums");
    expect(screen.getByText("Gear rows")).toBeInTheDocument();
  });

  it("opens when the server's floor rises, and stays open when it falls", () => {
    const group = (open: boolean) => (
      <DiverFileGroupDisclosure id="notes" label="Diver notes" summary="1 note" open={open}>
        <p>Note body</p>
      </DiverFileGroupDisclosure>
    );
    const { rerender } = render(group(false));
    const details = screen.getByTestId("diver-file-group-notes");
    expect(details).not.toHaveAttribute("open");
    rerender(group(true));
    expect(details).toHaveAttribute("open");
    rerender(group(false));
    expect(details).toHaveAttribute("open");
    instance(details, HTMLDetailsElement).open = false;
    fireEvent(details, new Event("toggle"));
    expect(details).not.toHaveAttribute("open");
  });

  it("opens a group when its own outcome needs to be seen", () => {
    render(
      <DiverFileGroupDisclosure id="notes" label="Diver notes" summary="1 note" open>
        <p>Note body</p>
      </DiverFileGroupDisclosure>,
    );

    const details = screen.getByTestId("diver-file-group-notes");
    expect(details).toHaveAttribute("open");
    const summary = details.querySelector("summary");
    expect(summary).toHaveTextContent(/diver notes\s*1 note/i);
    // The rule belongs to the group, not the summary: open or shut, each
    // group draws the one line under itself and the file reads as one list.
    expect(details.closest("section")).toHaveClass("border-b", "first:border-t");
    expect(summary).not.toHaveClass("border-y");
  });

  /** The whole point of this sweep: one grammar. */
  it("is the same door at every width, in every variant", () => {
    render(
      <>
        <DiverFileGroupDisclosure id="notes" label="Diver notes" summary="None">
          <p>Note body</p>
        </DiverFileGroupDisclosure>
        <DiverFileGroupDisclosure id="gear" label="Gear and sizes" summary="Gear details" stacked>
          <p>Gear rows</p>
        </DiverFileGroupDisclosure>
        <DiverFileGroupDisclosure id="waiver" label="Waiver" summary="Not signed" open>
          <p>Waiver actions</p>
        </DiverFileGroupDisclosure>
      </>,
    );

    for (const id of ["notes", "gear", "waiver"]) {
      const details = screen.getByTestId(`diver-file-group-${id}`);
      const summary = details.querySelector("summary");
      expect(details.closest("section")).toHaveClass("border-b", "first:border-t");
      expect(summary).not.toHaveClass("sm:hidden");
      expect(details.querySelector(`#${id}-content`)).not.toHaveClass("sm:!block");
    }

    expect(screen.getByTestId("diver-file-group-notes")).not.toHaveAttribute("open");
    expect(screen.getByTestId("diver-file-group-gear")).not.toHaveAttribute("open");
    expect(screen.getByTestId("diver-file-group-waiver")).toHaveAttribute("open");
  });

  it("gives the summary a touch floor and one content region", () => {
    render(
      <DiverFileGroupDisclosure
        id="certifications"
        label="Certification records"
        summary="PADI Open Water"
      >
        <p>Certification rows</p>
      </DiverFileGroupDisclosure>,
    );

    const details = screen.getByTestId("diver-file-group-certifications");
    const summary = details.querySelector("summary");
    expect(summary).toHaveTextContent(/certification records\s*padi open water/i);
    expect(summary).toHaveClass("min-h-13");
    expect(summary).not.toHaveClass("max-sm:flex-wrap");
    expect(screen.getByText("PADI Open Water")).toHaveClass("shrink-0");
    expect(summary).toHaveAttribute("aria-controls", "certifications-content");
    expect(details).toHaveClass("group/diver-file");
  });

  /** **The door's ends are the column's**. */
  it("starts the caret and ends the fact on the column's own edges", () => {
    render(
      <DiverFileGroupDisclosure id="notes" label="Diver notes" summary="1 note">
        <p>Note body</p>
      </DiverFileGroupDisclosure>,
    );
    const summary = screen.getByTestId("diver-file-group-notes").querySelector("summary");
    const inline = [...(summary?.classList ?? [])].filter((token) =>
      /^(?:[a-z-]+:)*-?(?:p[xse]|m[xse])-/.test(token),
    );
    expect(inline).toEqual([]);
  });

  /**
   * The row's own label is the group's heading, and it carries the fragment the `?notice=`
   * redirects and the status ledger's fixes land on.
   */
  it("makes the row label the group's heading and its fragment target", () => {
    render(
      <DiverFileGroupDisclosure id="waiver" label="Waiver" summary="Signed · Good until Jul 21">
        <p>Waiver rows</p>
      </DiverFileGroupDisclosure>,
    );

    const heading = screen.getByRole("heading", { level: 2, name: "Waiver" });
    expect(heading).toHaveAttribute("id", "waiver");
    expect(heading.closest("summary")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Waiver" })).toBeInTheDocument();
  });

  /**
   * A group with nothing behind its fact is a row, not a door: a caret that
   * opens onto the summary again promises something the row cannot keep.
   */
  it("draws a plain row, no caret and no disclosure, when there is nothing to open", () => {
    render(
      <DiverFileGroupDisclosure id="waiver" label="Waiver" summary="Signed · Good until Jul 21" />,
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group.querySelector("details")).toBeNull();
    expect(group.querySelector("summary")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Waiver" })).toHaveAttribute(
      "id",
      "waiver",
    );
    expect(group).toHaveTextContent(/waiver\s*signed · good until jul 21/i);
    expect(group).toHaveClass("border-b", "first:border-t");
  });

  it("puts a long phone summary on its own wrapped line", () => {
    render(
      <DiverFileGroupDisclosure
        id="gear"
        label="Gear and sizes"
        summary="BCD M · Wetsuit M · Boots 8 · Fins M · Weights 6 kg"
        stacked
      >
        <p>Gear rows</p>
      </DiverFileGroupDisclosure>,
    );

    const summary = screen.getByTestId("diver-file-group-gear").querySelector("summary");
    const label = summary?.querySelector("h2");
    const value = summary?.querySelector("span.text-sm");

    expect(summary).toHaveClass("max-sm:flex-wrap", "max-sm:py-2");
    expect(label).toHaveClass("min-w-0", "flex-1");
    expect(value).toHaveClass(
      "min-w-0",
      "max-w-full",
      "max-sm:ms-6",
      "max-sm:basis-full",
      "max-sm:whitespace-normal",
      "max-sm:break-words",
    );
    expect(value).not.toHaveClass("shrink-0");
  });

  /** From `sm` up a stacked fact shares the label's line, and the fact is what gives way. */
  it("keeps the label on one line from sm up and wraps a long fact beside it", () => {
    render(
      <DiverFileGroupDisclosure
        id="certifications"
        label="Certification records"
        summary="PADI Advanced Open Water · self-declared, not yet checked against the card"
        summaryTone="warning"
        stacked
      >
        <p>Certification rows</p>
      </DiverFileGroupDisclosure>,
    );

    const summary = screen.getByTestId("diver-file-group-certifications").querySelector("summary");
    const label = summary?.querySelector("h2");
    const value = summary?.querySelector("span.text-sm");

    expect(label).toHaveClass("flex-1", "sm:min-w-max");
    expect(value).toHaveClass("min-w-0", "sm:text-end");
    expect(value).not.toHaveClass("sm:shrink-0");
  });
});

/**
 * A deep link into a group (`#card-awaiting` from the status ledger's "Verify it") opens the door
 * and lands the viewport on the target.
 */
describe("a deep link into a group", () => {
  const originalHash = window.location.hash;
  const frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    frames.length = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.location.hash = originalHash;
  });

  const runFrame = () => {
    const next = frames.shift();
    if (!next) throw new Error("no frame queued");
    next(performance.now());
  };

  it("opens the group and scrolls only once the target is rendered", () => {
    window.location.hash = "#card-awaiting";
    const checkVisibility = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    Element.prototype.checkVisibility = checkVisibility;

    render(
      <DiverFileGroupDisclosure id="certifications" label="Certification records" summary="1 card">
        <div id="card-awaiting" tabIndex={-1}>
          <button type="button">Verify certification record</button>
        </div>
      </DiverFileGroupDisclosure>,
    );

    const details = instance(
      screen.getByTestId("diver-file-group-certifications"),
      HTMLDetailsElement,
    );
    expect(details.open).toBe(true);
    const target = instance(document.getElementById("card-awaiting"), HTMLElement);

    // Two frames with the body still skipped: no scroll yet, another frame asked for.
    runFrame();
    runFrame();
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    // The frame where the body is rendered: one scroll, and focus on the first control inside the
    // target (a `tabindex="-1"` landing is a region, not a control).
    runFrame();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Verify certification record" }),
    );
    expect(frames).toHaveLength(0);
  });

  it("gives up waiting on a target that never renders, without scrolling to it", () => {
    window.location.hash = "#card-awaiting";
    Element.prototype.checkVisibility = vi.fn(() => false);

    render(
      <DiverFileGroupDisclosure id="certifications" label="Certification records" summary="1 card">
        <div id="card-awaiting" tabIndex={-1} />
      </DiverFileGroupDisclosure>,
    );

    for (let i = 0; i < 61; i += 1) runFrame();
    expect(frames).toHaveLength(0);
    // Bounded: the loop ends by scrolling on the last try rather than spinning.
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
