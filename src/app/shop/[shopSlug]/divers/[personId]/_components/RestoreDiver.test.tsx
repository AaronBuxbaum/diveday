// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { DiverStatusLedger } from "./DiverStatusLedger";
import { RestoreDiver } from "./RestoreDiver";

// Restoring posts a server action, and with it the whole Next server runtime.
vi.mock("@/app/actions/undo", () => ({ undoAction: vi.fn() }));

afterEach(cleanup);

const t = staffTranslator("en-US");
const topGap = (element: Element | null) =>
  [...(element?.classList ?? [])].filter((token) => /^m[ty]-/.test(token));

/**
 * **The deleted panel is the record's first block, and it stands where the first block stands**.
 */
describe("the deleted diver's panel", () => {
  it("sits under the acts row at the status ledger's own gap", () => {
    render(<RestoreDiver personId="11111111-1111-4111-8111-111111111111" canRestore t={t} />);
    const panel = screen.getByRole("region", { name: t("divers.removed.heading") });
    cleanup();
    const { container } = render(
      <DiverStatusLedger
        rows={[{ kind: "waiver", tone: "danger", sentence: { key: "divers.status.waiverHeld" } }]}
        t={t}
        locale="en-US"
        timezone="America/Cancun"
        shopSlug="blue-mantis"
      />,
    );
    const ledger = container.querySelector("ul");
    expect(topGap(ledger)).toEqual(["mt-8"]);
    expect(topGap(panel)).toEqual(topGap(ledger));
  });
});
