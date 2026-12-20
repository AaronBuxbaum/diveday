// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAFETY_TOAST_MS } from "@/components/Toast";
import { StageStrip, type StageStripCopy } from "./StageStrip";

const copy: StageStripCopy = {
  legend: "Where the boat is",
  errorRefusal: "That didn’t save. Check your connection and tap again.",
  taps: [
    { stage: "boarding", label: "Boarding", shortLabel: "Board" },
    { stage: "underway", label: "Underway", shortLabel: "Out" },
    { stage: "surface", label: "Surface", shortLabel: "Surface" },
    { stage: "heading_in", label: "Heading in", shortLabel: "Inbound" },
    { stage: "home", label: "Home", shortLabel: "Home" },
  ],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("StageStrip, refused twice", () => {
  it("says a second refusal after the first toast has left", async () => {
    vi.useFakeTimers();
    const refuse = async () => ({ ok: false, reason: "error" }) as const;
    render(<StageStrip action={refuse} copy={copy} current="boarding" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Underway" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(copy.errorRefusal);
    await act(async () => {
      vi.advanceTimersByTime(SAFETY_TOAST_MS + 1000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Underway" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(copy.errorRefusal);
  });
});
