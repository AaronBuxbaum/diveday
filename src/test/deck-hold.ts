import { act } from "@testing-library/react";
import { vi } from "vitest";
import { DOUBLE_TAP_GUARD_MS } from "@/features/boarding/manifest-deck/DeckFlow";

/** Opens a person on the Deck, then lets their record button's double-tap hold run out. */
export function openPastTheHold(open: () => void): void {
  const alreadyFake = vi.isFakeTimers();
  if (!alreadyFake) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    open();
    act(() => {
      vi.advanceTimersByTime(DOUBLE_TAP_GUARD_MS);
    });
  } finally {
    if (!alreadyFake) vi.useRealTimers();
  }
}
