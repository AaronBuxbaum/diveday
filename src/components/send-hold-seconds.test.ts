import { describe, expect, it } from "vitest";
import { SEND_HOLD_MS } from "@/lib/messages/held-sends";
import { heldSendSecondsLeft } from "./send-hold-seconds";

describe("heldSendSecondsLeft", () => {
  it("counts whole seconds down to zero and never below, from ticks rather than a clock", () => {
    expect(heldSendSecondsLeft(SEND_HOLD_MS, 0)).toBe(8);
    expect(heldSendSecondsLeft(SEND_HOLD_MS, 3_100)).toBe(5);
    expect(heldSendSecondsLeft(SEND_HOLD_MS, 9_000)).toBe(0);
  });
});
