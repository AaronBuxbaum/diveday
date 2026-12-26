// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderStaff } from "@/test/staff-intl";

vi.mock("@/app/shop/[shopSlug]/actions", () => ({ helpRequestAction: vi.fn() }));

import { HelpRequestControl, HelpRequestProvider } from "./HelpRequestControl";

afterEach(cleanup);

const ANA = { personId: "ana", fullName: "Ana Ruiz" };
const BEN = { personId: "ben", fullName: "Ben Okafor" };

const row = (crew: (typeof ANA)[]) => (
  <HelpRequestProvider>
    <HelpRequestControl
      requestId="request-1"
      revision={7}
      status="requested"
      helperPersonId={null}
      helperPersonName={null}
      label="Arrange help"
      crew={crew}
      meetingLine={null}
    />
  </HelpRequestProvider>
);

it("asks again, never names another crew member, when the picked helper leaves the crew", () => {
  const { rerender } = renderStaff(row([ANA, BEN]));
  fireEvent.click(screen.getByRole("button", { name: "Arrange help" }));
  const crew = screen.getByLabelText<HTMLSelectElement>("Crew member");
  fireEvent.change(crew, { target: { value: "ben" } });
  // Ben is taken off the boat on another screen and Today refreshes itself.
  rerender(row([ANA]));
  expect(crew.value).toBe("");
  expect(crew.checkValidity()).toBe(false);
});
