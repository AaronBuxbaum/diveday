import { describe, expect, it } from "vitest";
import { SETTLED_CHECK_TEXT_INSET, SETTLED_MARK_GAP, SETTLED_MARK_SIZE } from "./settled-mark";

const steps = (className: string) => Number(className.split("-")[1]);

describe("the settle mark's geometry", () => {
  it("hangs a line under the label at the mark plus its gap", () => {
    expect(steps(SETTLED_CHECK_TEXT_INSET)).toBe(
      steps(SETTLED_MARK_SIZE) + steps(SETTLED_MARK_GAP),
    );
  });
});
