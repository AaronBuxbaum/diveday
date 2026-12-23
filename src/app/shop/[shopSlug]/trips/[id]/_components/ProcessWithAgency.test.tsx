// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  EXTENSION_MARKER_ATTRIBUTE,
  type ProcessingQuery,
} from "@/lib/certifications/cert-check-extension";
import { renderStaff } from "@/test/staff-intl";
import { ProcessWithAgency } from "./ProcessWithAgency";

vi.mock("@/components/useCertCheckExtension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/useCertCheckExtension")>()),
  requestProcessing: vi.fn(),
}));
const { requestProcessing } = await import("@/components/useCertCheckExtension");

const query = {
  agency: "padi",
  firstName: "Lena",
  lastName: "Ortiz",
  birthDate: null,
  email: null,
  certifiedOn: "2026-07-20",
} as const;

const ssiQuery = { ...query, agency: "ssi", certifiedOn: null } as const;

function renderButton(shown: ProcessingQuery = query, agency = "PADI") {
  renderStaff(
    <>
      <ProcessWithAgency query={shown} certificationId="c-1" agency={agency} />
      <form data-mark-processed="c-1">
        <button type="submit">mark sent</button>
      </form>
    </>,
  );
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(EXTENSION_MARKER_ATTRIBUTE);
});

it("draws nothing without a current extension", () => {
  renderButton();
  expect(screen.queryByRole("button", { name: "Process with PADI" })).toBeNull();
  document.documentElement.setAttribute(EXTENSION_MARKER_ATTRIBUTE, "1.8.0");
  cleanup();
  renderButton();
  expect(screen.queryByRole("button", { name: "Process with PADI" })).toBeNull();
});

it.each([
  ["manual_opened", /choose Add Student there/],
  ["signed_out", /^Sign in to the PADI Pros’ Site first/],
  ["no_access", /^Chrome keeps the extension off PADI’s site/],
  ["extension_reloaded", /reload/i],
  ["timeout", "Couldn’t open PADI’s page."],
] as const)("says what %s means, and marks nothing sent", async (reason, words) => {
  document.documentElement.setAttribute(EXTENSION_MARKER_ATTRIBUTE, "1.10.0");
  vi.mocked(requestProcessing).mockResolvedValue(reason);
  renderButton();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Process with PADI" })));
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(vi.mocked(requestProcessing).mock.lastCall?.[0]).toEqual(query);
});

it.each([
  ["manual_opened", /isn’t in MySSI yet/],
  ["signed_out", /^Sign in to MySSI first/],
  ["timeout", "Couldn’t open SSI’s page."],
] as const)("names MySSI, never PADI, for an SSI card: %s", async (reason, words) => {
  document.documentElement.setAttribute(EXTENSION_MARKER_ATTRIBUTE, "1.10.0");
  vi.mocked(requestProcessing).mockResolvedValue(reason);
  renderButton(ssiQuery, "SSI");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Process with SSI" })));
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.queryByText(/PADI/)).toBeNull();
  expect(vi.mocked(requestProcessing).mock.lastCall?.[0]).toEqual(ssiQuery);
});

it("puts the staffer on Mark sent when they come back", async () => {
  document.documentElement.setAttribute(EXTENSION_MARKER_ATTRIBUTE, "1.10.0");
  vi.mocked(requestProcessing).mockResolvedValue("manual_opened");
  Element.prototype.scrollIntoView = vi.fn();
  renderButton();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Process with PADI" })));
  act(() => vi.mocked(requestProcessing).mock.lastCall?.[1]());
  expect(screen.getByRole("button", { name: "mark sent" })).toHaveFocus();
});
