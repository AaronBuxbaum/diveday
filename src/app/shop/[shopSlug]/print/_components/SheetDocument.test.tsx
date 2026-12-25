// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PACKET_PAPER } from "@/lib/platform/print-sheets";
import { SheetDocument } from "./SheetDocument";

vi.mock("@/components/paper/AutoPrint", () => ({ AutoPrint: () => null }));

afterEach(cleanup);

function renderSheet(printOnly?: React.ReactNode) {
  render(
    <SheetDocument
      backHref="/shop/blue-mantis"
      paper={PACKET_PAPER}
      brandDisplayFont={null}
      backLabel="Back"
      printLabel="Print"
      printOnly={printOnly}
    >
      <p>the sheet</p>
    </SheetDocument>,
  );
  return screen.getByText("the sheet").closest(".paper-sheet-frame");
}

/** `e2e/departure-log.spec.ts` and `e2e/visual-print.spec.ts` prove in a browser what the mark does. */
describe("SheetDocument's print-only sheets", () => {
  it("marks the frame print-only and says its own words on the screen, outside that frame", () => {
    const frame = renderSheet(<h1>What is printing</h1>);
    expect(frame).toHaveAttribute("data-paper-print-only", "");
    expect(frame).not.toContainElement(screen.getByRole("heading", { name: "What is printing" }));
  });

  it("leaves every other document's sheets on the screen", () => {
    expect(renderSheet()).not.toHaveAttribute("data-paper-print-only");
  });
});
