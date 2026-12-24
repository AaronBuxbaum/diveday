// @vitest-environment jsdom

import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAFF_MESSAGES, staffTranslator } from "@/i18n/staff-messages";
import { MIN_EXTENSION_VERSION } from "@/lib/certifications/cert-check-extension";
import { renderStaff } from "@/test/staff-intl";
import {
  CertCheckReadinessFixes,
  CertCheckReadinessLine,
  CertCheckReadinessProvider,
} from "./CertCheckReadiness";

const staff = staffTranslator("en-US");

vi.mock("@/components/useCertCheckExtension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/useCertCheckExtension")>()),
  requestExtensionHello: vi.fn(),
  requestPadiSession: vi.fn(),
}));
const { requestExtensionHello, requestPadiSession } = await import(
  "@/components/useCertCheckExtension"
);

const COPY = STAFF_MESSAGES["en-US"].settings.main.certCheck;
const AGENCIES = [
  { key: "naui", name: "NAUI" },
  { key: "sdi", name: "SDI" },
  { key: "gue", name: "GUE" },
];

function Row({ padiOn = true }: { padiOn?: boolean }) {
  return (
    <CertCheckReadinessProvider agencies={AGENCIES} padiOn={padiOn}>
      <p data-testid="line">
        <CertCheckReadinessLine />
      </p>
      <CertCheckReadinessFixes />
    </CertCheckReadinessProvider>
  );
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-diveday-cert-check");
  vi.mocked(requestExtensionHello).mockReset();
  vi.mocked(requestPadiSession).mockReset();
});

describe("the Card checks row", () => {
  it("says Not added, and asks the extension nothing, when it is not here", () => {
    renderStaff(<Row />);
    expect(screen.getByTestId("line")).toHaveTextContent(staff("settings.main.certCheck.notAdded"));
    expect(requestExtensionHello).not.toHaveBeenCalled();
  });

  it("says how to update an outdated copy", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.2.0");
    renderStaff(<Row />);
    expect(screen.getByTestId("line")).toHaveTextContent(
      `Update the extension: this browser has 1.2.0, DiveDay needs ${MIN_EXTENSION_VERSION}.`,
    );
    expect(screen.getByText(COPY.updateSteps)).toBeVisible();
  });

  it("names what is ready when Settings loads, and the one step for each thing that is not", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", MIN_EXTENSION_VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue({
      version: MIN_EXTENSION_VERSION,
      agencies: ["naui", "sdi", "gue", "padi"],
      elearning: ["padi"],
      blocked: ["sdi"],
    });
    vi.mocked(requestPadiSession).mockResolvedValue("signed_out");
    await act(async () => {
      renderStaff(<Row />);
    });
    expect(screen.getByTestId("line")).toHaveTextContent("Ready for NAUI, GUE · PADI: signed out");
    expect(screen.getByText(/^Chrome keeps the extension off SDI’s site\./)).toBeVisible();
    expect(
      screen.getByRole("link", { name: staff("settings.main.certCheck.padiOpen") }),
    ).toHaveAttribute("href", "https://pro.padi.com/");
  });

  it("asks nothing of PADI when the shop's switch is off, and has no step when all is ready", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", MIN_EXTENSION_VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue({
      version: MIN_EXTENSION_VERSION,
      agencies: ["naui", "sdi", "gue"],
      elearning: [],
      blocked: [],
    });
    await act(async () => {
      renderStaff(<Row padiOn={false} />);
    });
    expect(screen.getByTestId("line")).toHaveTextContent("Ready for NAUI, SDI, GUE · PADI: off");
    expect(requestPadiSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("says to reload when the extension never answers", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", MIN_EXTENSION_VERSION);
    vi.mocked(requestExtensionHello).mockResolvedValue(null);
    await act(async () => {
      renderStaff(<Row />);
    });
    expect(screen.getByTestId("line")).toHaveTextContent(COPY.silent);
  });
});
