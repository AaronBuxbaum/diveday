// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIN_EXTENSION_VERSION } from "@/lib/certifications/cert-check-extension";
import { CertCheckTry, type CertCheckTryCopy } from "./CertCheckTry";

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
const COPY: CertCheckTryCopy = {
  run: "Run the checks",
  running: "Running…",
  samples: "Sample lookups",
  padi: "PADI Pros’ Site",
  passed: "Passed",
  failed: "Failed",
  notListed: "Not in this copy",
  signedIn: "Signed in",
  signedOut: "Signed out",
  noTab: "No PADI tab open",
  noAnswer: "No answer",
  noAccess: "Not allowed on PADI’s site",
  allowSite:
    "Chrome keeps the extension off {agency}’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
  failedNext: "Send this to DiveDay below.",
  padiOff:
    "PADI checks are off for this shop. An owner or manager can turn them on in Settings, Features.",
  send: "Send to DiveDay",
  sending: "Sending…",
  sent: "Sent. Thanks.",
  sendFailed: "Couldn’t send it. Try again.",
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
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn />);
    expect(screen.getByRole("button", { name: "Run the checks" })).toBeDisabled();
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
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run the checks" }));
    });

    const samples = screen.getByRole("list", { name: "Sample lookups" });
    expect(samples.querySelectorAll("li")[0]).toHaveTextContent("SSIPassed");
    expect(samples.querySelectorAll("li")[1]).toHaveTextContent(
      "NAUIFailedSend this to DiveDay below.",
    );
    expect(samples.querySelectorAll("li")[2]).toHaveTextContent("GUENot in this copy");
    // GUE is not in this copy's list, so it was never sent.
    expect(vi.mocked(requestDryRun).mock.calls.map(([agency]) => agency)).toEqual(["ssi", "naui"]);
    expect(screen.getByText("Signed in")).toBeVisible();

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
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run the checks" }));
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
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run the checks" }));
    });
    expect(requestDryRun).not.toHaveBeenCalled();
    expect(requestPadiSession).not.toHaveBeenCalled();
    const samples = screen.getByRole("list", { name: "Sample lookups" });
    for (const item of samples.querySelectorAll("li")) expect(item).toHaveTextContent("No answer");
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
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run the checks" }));
    });
    const items = screen.getByRole("list", { name: "Sample lookups" }).querySelectorAll("li");
    expect(items[0]).toHaveTextContent("SSIPassed");
    expect(items[1]).toHaveTextContent(
      "NAUIFailedChrome keeps the extension off NAUI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
    );
    expect(items[2]).toHaveTextContent("GUEFailedSend this to DiveDay below.");
    expect(screen.getByText("Not allowed on PADI’s site")).toBeVisible();
    expect(
      screen.getByText(
        "Chrome keeps the extension off PADI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
      ),
    ).toBeVisible();
  });

  it("says the shop's PADI checks are off beside the PADI step", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", VERSION);
    render(<CertCheckTry agencies={AGENCIES} copy={COPY} padiOn={false} />);
    expect(screen.getByText(COPY.padiOff)).toBeVisible();
  });
});
