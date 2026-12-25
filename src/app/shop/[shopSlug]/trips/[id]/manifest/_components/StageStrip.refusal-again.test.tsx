// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAFETY_TOAST_MS } from "@/components/Toast";
import { renderStaff } from "@/test/staff-intl";
import { StageStrip } from "./StageStrip";

const REFUSAL = "That didn’t save. Check your connection and tap again.";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("StageStrip, refused twice", () => {
  it("says a second refusal after the first toast has left", async () => {
    vi.useFakeTimers();
    const refuse = async () => ({ ok: false, reason: "error" }) as const;
    renderStaff(<StageStrip action={refuse} current="boarding" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Underway" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
    await act(async () => {
      vi.advanceTimersByTime(SAFETY_TOAST_MS + 1000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Underway" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
  });
});
