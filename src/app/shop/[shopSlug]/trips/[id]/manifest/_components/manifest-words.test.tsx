// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MedicalAlertReader } from "@/app/shop/[shopSlug]/_components/MedicalAlertReader";
import type { MedicalAlertResult } from "@/features/boarding/medical-alert-reveal";
import { savedCopy } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { MANIFEST_WORDS } from "../page-body";
import { OnThisPhoneCard } from "./OnThisPhoneCard";
import "@/test/client-navigation";

const held = vi.hoisted((): { copy: OfflineManifestEnvelope | null } => ({ copy: null }));
vi.mock("@/features/boarding/offline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/boarding/offline")>()),
  loadOfflineManifest: async () => held.copy,
}));

const t = staffTranslator("en-US");
const BARE_KEY = /\b(manifest|shared|trips|words)\.\w/;

function draw(children: ReactNode) {
  return render(
    <StaffIntlProvider locale="en-US" timeZone="America/New_York" namespaces={MANIFEST_WORDS}>
      {children}
    </StaffIntlProvider>,
  );
}

function expectWords() {
  const labels = [...document.querySelectorAll("[aria-label], [title]")].map(
    (node) => `${node.getAttribute("aria-label")} ${node.getAttribute("title")}`,
  );
  expect([document.body.textContent, ...labels].join(" ")).not.toMatch(BARE_KEY);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  held.copy = null;
});

describe("the words the manifest page sends its phone card and medical alerts", () => {
  it("cover the phone card with no copy, and with one holding marks to send, refused and stripped", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const empty = draw(<OnThisPhoneCard payload={savedCopy().snapshot} locale="en-US" />);
    await screen.findByText(t("trips.offlineManifestManager.offlineNoSavedCopy"));
    expectWords();
    empty.unmount();

    held.copy = savedCopy();
    held.copy.medicalAlertsSavedBy = { personId: "p", name: "Yusra Idrissi", savedAt: "" };
    held.copy.events.push(
      anOfflineRollCallEvent({ clientEventId: "waiting", syncStatus: "pending" }),
      anOfflineRollCallEvent({ clientEventId: "refused", syncStatus: "rejected" }),
      anOfflineRollCallEvent({
        clientEventId: "stripped",
        checkpoint: "after_dive_1",
        syncStatus: "applied",
        noteDisposition: "discarded_erasure_cutoff",
      }),
    );
    draw(<OnThisPhoneCard payload={savedCopy().snapshot} locale="en-US" />);
    await screen.findByText(t("trips.offlineManifestManager.offlineWithSavedCopy"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      t("trips.offlineManifestManager.reconcileRejected", { count: 1 }),
    );
    expect(screen.getByText(t("shared.offlineManifest.reconcile.noteRemoved"))).toBeInTheDocument();
    expectWords();
  });

  it("cover a medical alert that is shown, and one that has no signal", async () => {
    const show = async (): Promise<MedicalAlertResult> => ({ ok: true, text: "Asthma" });
    const reader = {
      show,
      unreadable: "Ask a manager.",
      savedSeat: { tripId: "t", bookingId: "b" },
    };
    const press = (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    draw(<MedicalAlertReader {...reader} />);
    expectWords();
    await press(t("manifest.medicalAlertShow"));
    expect(screen.getByRole("alert")).toHaveTextContent(t("manifest.medicalAlertNoSignal"));
    expectWords();
    online.mockReturnValue(true);
    await press(t("manifest.medicalAlertShow"));
    expect(screen.getByText("Asthma")).toBeInTheDocument();
    expectWords();
  });

  it.each([
    ["not_yet", "manifest.medicalAlertEmergencyNotYet"],
    ["closed", "manifest.medicalAlertEmergencyClosed"],
  ] as const)("cover an emergency read refused as %s", async (reason, words) => {
    draw(
      <MedicalAlertReader
        unreadable="Ask a manager."
        emergency={async () => ({ ok: false, reason })}
      />,
    );
    expectWords();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.medicalAlertEmergencyOffer") }));
    expectWords();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: t("manifest.medicalAlertEmergencyConfirm") }),
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent(t(words));
    expectWords();
  });
});
