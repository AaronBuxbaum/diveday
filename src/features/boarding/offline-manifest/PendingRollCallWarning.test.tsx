// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { PendingRollCallWarning } from "./PendingRollCallWarning";

const t = offlineManifestTranslator("en-US");

describe("PendingRollCallWarning", () => {
  it("warns, politely, while marks are still queued", () => {
    const { getByRole } = render(<PendingRollCallWarning t={t} pending />);
    expect(getByRole("status").textContent).toBe(
      t("shared.offlineManifest.reconcile.pendingExpiryWarning"),
    );
  });

  it("shows nothing once the queue is empty", () => {
    const { container } = render(<PendingRollCallWarning t={t} pending={false} />);
    expect(container.innerHTML).toBe("");
  });
});
