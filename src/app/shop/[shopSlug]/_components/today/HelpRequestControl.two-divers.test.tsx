// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HelpRequestActionResult } from "@/app/shop/[shopSlug]/actions";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";

const { helpRequestAction } = vi.hoisted(() => ({ helpRequestAction: vi.fn() }));
vi.mock("@/app/shop/[shopSlug]/actions", () => ({ helpRequestAction }));

import { HelpRequestControl, HelpRequestProvider } from "./HelpRequestControl";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const CREW = [
  { personId: "person-1", fullName: "Sam Rivera" },
  { personId: "person-2", fullName: "Ana Lopez" },
];

/** Two divers on Today who asked for help, under the one provider the page draws. */
function renderTwoDivers() {
  return renderStaff(
    <HelpRequestProvider>
      {["request-a", "request-b"].map((requestId) => (
        <div key={requestId} data-testid={requestId}>
          <HelpRequestControl
            requestId={requestId}
            revision={7}
            status="requested"
            helperPersonId={null}
            helperPersonName={null}
            label="Arrange help"
            crew={CREW}
            meetingLine={null}
          />
        </div>
      ))}
    </HelpRequestProvider>,
  );
}

async function assign(requestId: string) {
  helpRequestAction.mockResolvedValueOnce({
    ok: true,
    requestId,
    effect: "assigned",
    helperPersonId: "person-1",
    revision: 8,
  } satisfies HelpRequestActionResult);
  const row = within(screen.getByTestId(requestId));
  fireEvent.click(row.getByRole("button", { name: "Arrange help" }));
  fireEvent.change(row.getByLabelText("Crew member"), { target: { value: "person-1" } });
  await act(async () => {
    fireEvent.click(row.getByRole("button", { name: staff("today.helpRequest.confirmHelper") }));
  });
}

describe("two divers' help requests on Today", () => {
  it("keeps the first diver's editor folded when the second diver's answer arrives", async () => {
    renderTwoDivers();
    await assign("request-a");
    const first = within(screen.getByTestId("request-a"));
    expect(first.queryByLabelText("Crew member")).toBeNull();

    await assign("request-b");

    expect(first.queryByLabelText("Crew member")).toBeNull();
  });

  it("keeps an editor the desk reopened when another diver's answer arrives", async () => {
    renderTwoDivers();
    await assign("request-a");
    const first = within(screen.getByTestId("request-a"));
    fireEvent.click(first.getByRole("button", { name: "Arrange help" }));
    fireEvent.change(first.getByLabelText("Crew member"), { target: { value: "person-2" } });

    await assign("request-b");

    expect(first.getByLabelText("Crew member")).toHaveValue("person-2");
  });
});
