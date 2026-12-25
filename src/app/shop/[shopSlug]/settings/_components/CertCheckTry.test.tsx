// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAFF_MESSAGES, staffTranslator } from "@/i18n/staff-messages";
import { MIN_EXTENSION_VERSION } from "@/lib/certifications/cert-check-extension";
import { renderStaff } from "@/test/staff-intl";
import { CertCheckTry } from "./CertCheckTry";

const staff = staffTranslator("en-US");

vi.mock("@/components/useCertCheckExtension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/useCertCheckExtension")>()),
  requestExtensionHello: vi.fn(),
  requestDryRun: vi.fn(),
  requestPadiSession: vi.fn(),
}));
vi.mock("@/app/actions/agency-check-report", () => ({
  sendCertCheckTryReportAction: vi.fn(),
}));
const { requestExtensionHello, requestDryRun, requestPadiSession } = await import(
  "@/components/useCertCheckExtension"
);
const { sendCertCheckTryReportAction } = await import("@/app/actions/agency-check-report");

/**
 * The steps behind the Card checks line: each step's outcome from the
 * extension's own answers, and one tap that sends versions and outcomes,
 * never a person, to DiveDay.
 */
const COPY = {
  ...STAFF_MESSAGES["en-US"].settings.certChecks,
  padiOff: STAFF_MESSAGES["en-US"].shared.padiChecksOff,
};
const AGENCIES = [
  { key: "ssi", name: "SSI" },
  { key: "naui", name: "NAUI" },
  { key: "gue", name: "GUE" },
];
const VERSION = MIN_EXTENSION_VERSION;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-diveday-cert-check");
});

describe("CertCheckTry", () => {
  it("runs nothing on a copy older than DiveDay needs", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.2.0");
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn />);
    expect(screen.getByRole("button", { name: staff("settings.certChecks.run") })).toBeDisabled();
  });

  it("says how each sample lookup and the PADI tab went, and sends that to DiveDay with no person in it", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue({
      version: VERSION,
      agencies: ["ssi", "naui"],
      elearning: ["padi"],
      blocked: [],
    });
    vi.mocked(requestDryRun).mockImplementation(async (agency) =>
      agency === "ssi"
        ? { ok: true, filled: true, typed: true, submitted: true, hostAccess: true, missing: [] }
        : {
            ok: true,
            filled: false,
            typed: false,
            submitted: false,
            hostAccess: true,
            missing: ["birthDate"],
          },
    );
    vi.mocked(requestPadiSession).mockResolvedValue("signed_in");
    vi.mocked(sendCertCheckTryReportAction).mockResolvedValue({ ok: true });
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: staff("settings.certChecks.run") }));
    });

    const samples = screen.getByRole("list", { name: staff("settings.certChecks.samples") });
    expect(samples.querySelectorAll("li")[0]).toHaveTextContent("SSIPassed");
    expect(samples.querySelectorAll("li")[1]).toHaveTextContent(
      "NAUIFailedSend this to DiveDay below.",
    );
    expect(samples.querySelectorAll("li")[2]).toHaveTextContent("GUENot in this copy");
    // GUE is not in this copy's list, so it was never sent.
    expect(vi.mocked(requestDryRun).mock.calls.map(([agency]) => agency)).toEqual(["ssi", "naui"]);
    expect(screen.getByText(staff("settings.certChecks.signedIn"))).toBeVisible();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: COPY.send })));
    expect(screen.getByText(COPY.sent)).toBeVisible();
    const report = JSON.parse(vi.mocked(sendCertCheckTryReportAction).mock.calls[0]?.[0] ?? "");
    expect(Object.keys(report)).toEqual([
      "report",
      "at",
      "extension",
      "minimum",
      "agencies",
      "elearning",
      "samples",
      "padi",
      "browser",
    ]);
    expect(report).toMatchObject({
      extension: VERSION,
      minimum: VERSION,
      padi: "signed_in",
      samples: {
        ssi: { result: "passed", hostAccess: true },
        naui: { result: "failed", missing: ["birthDate"] },
        gue: { result: "not_listed" },
      },
    });
  });

  it("keeps the Send button when DiveDay did not take the report", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue(null);
    vi.mocked(sendCertCheckTryReportAction).mockResolvedValue({ ok: false });
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: staff("settings.certChecks.run") }));
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: COPY.send })));
    expect(screen.getByRole("button", { name: COPY.send })).toBeEnabled();
    expect(screen.queryByText(COPY.sent)).toBeNull();
  });

  it("sends no dry run when the extension does not answer", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue(null);
    vi.mocked(requestDryRun).mockClear();
    vi.mocked(requestPadiSession).mockClear();
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: staff("settings.certChecks.run") }));
    });
    expect(requestDryRun).not.toHaveBeenCalled();
    expect(requestPadiSession).not.toHaveBeenCalled();
    const samples = screen.getByRole("list", { name: staff("settings.certChecks.samples") });
    for (const item of samples.querySelectorAll("li"))
      expect(item).toHaveTextContent(staff("settings.certChecks.noAnswer"));
  });

  it("fails a sample whose agency's site Chrome keeps the extension off, and says what to do next", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue({
      version: VERSION,
      agencies: ["ssi", "naui", "gue"],
      elearning: ["padi"],
      blocked: ["naui"],
    });
    vi.mocked(requestDryRun).mockImplementation(async (agency) => ({
      ok: true,
      filled: agency !== "gue",
      typed: agency !== "gue",
      submitted: agency !== "gue",
      hostAccess: agency !== "naui",
      missing: agency === "gue" ? ["number"] : [],
    }));
    vi.mocked(requestPadiSession).mockResolvedValue("no_access");
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: staff("settings.certChecks.run") }));
    });
    const items = screen
      .getByRole("list", { name: staff("settings.certChecks.samples") })
      .querySelectorAll("li");
    expect(items[0]).toHaveTextContent("SSIPassed");
    expect(items[1]).toHaveTextContent(
      "NAUIFailedChrome keeps the extension off NAUI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
    );
    expect(items[2]).toHaveTextContent("GUEFailedSend this to DiveDay below.");
    expect(screen.getByText(staff("settings.certChecks.noAccess"))).toBeVisible();
    expect(
      screen.getByText(
        "Chrome keeps the extension off PADI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
      ),
    ).toBeVisible();
  });

  it("says the shop's PADI checks are off beside the PADI step", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    renderStaff(<CertCheckTry agencies={AGENCIES} padiOn={false} />);
    expect(screen.getByText(COPY.padiOff)).toBeVisible();
  });
});
