// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { nowMs } from "@/lib/time/clock";
import { OfflineManifestList } from "./ManifestList";
import { savedCopy } from "./section-fixtures.test-support";

vi.mock("@/features/boarding/offline", async (original) => ({
  ...(await original<typeof import("@/features/boarding/offline")>()),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = offlineManifestTranslator("en-US");
const MINUTE = 60_000;

/** A copy saved `age` ago, for `tripId`, from `shop`. */
function copy({
  age = MINUTE,
  tripId = "trip-1",
  shop = "Blue Mantis Divers",
  expired = false,
}: {
  age?: number;
  tripId?: string;
  shop?: string;
  expired?: boolean;
} = {}) {
  const saved = savedCopy();
  saved.snapshot.savedAt = new Date(nowMs() - age).toISOString();
  if (expired) saved.snapshot.expiresAt = new Date(nowMs() - MINUTE).toISOString();
  saved.snapshot.shop.name = shop;
  saved.snapshot.manifests[0].trip.id = tripId;
  saved.snapshot.manifests[0].trip.title = `Trip ${tripId}`;
  return saved;
}

function list(
  saved: OfflineManifestEnvelope[] | null,
  props: Partial<Parameters<typeof OfflineManifestList>[0]> = {},
) {
  return render(
    <OfflineManifestList
      t={t}
      shellVersionCopy={{ staleBanner: "", updateBanner: "", refreshButton: "" }}
      list={saved}
      message=""
      discardNotice={null}
      {...props}
    />,
  );
}

const online = (value: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
const allCurrent = t("shared.offlineManifest.list.freshnessAllCurrent");
const needRefresh = (count: number) =>
  t("shared.offlineManifest.list.freshnessNeedRefresh", { count });
const foreign = t("shared.offlineManifest.reconcile.foreignPending");

describe("nothing saved to show", () => {
  it.each([
    ["no copy was read yet", null],
    ["the store is empty", []],
    [
      "the only record carries no manifest",
      [{ ...copy(), snapshot: { ...copy().snapshot, manifests: [] } }],
    ],
  ])("says so when %s, with the way back", (_, saved) => {
    list(saved as OfflineManifestEnvelope[] | null);
    expect(
      screen.getByRole("heading", { name: t("shared.offlineManifest.list.headingEmpty") }),
    ).toBeVisible();
    expect(screen.getByText(t("shared.offlineManifest.list.emptyHint"))).toBeVisible();
    expect(screen.queryByText(t("shared.offlineManifest.list.unansweredEmpty"))).toBeNull();
    expect(screen.queryByText(foreign)).toBeNull();
  });

  it("never says nothing is saved when the store could not be read", () => {
    list([], { readFailed: true });
    expect(
      screen.getByRole("heading", { name: t("shared.offlineManifest.list.readFailedHeading") }),
    ).toBeVisible();
    expect(screen.getByText(t("shared.offlineManifest.single.readFailedHint"))).toBeVisible();
    expect(screen.queryByText(t("shared.offlineManifest.list.emptyHint"))).toBeNull();
  });

  it("says DiveDay did not answer in place of the empty hint", () => {
    online(true);
    list([], { fallback: "slow" });
    expect(screen.getByText(t("shared.offlineManifest.list.unansweredEmpty"))).toBeVisible();
    expect(screen.queryByText(t("shared.offlineManifest.list.emptyHint"))).toBeNull();
  });

  it("keeps the read failure's hint beside an unanswered live site", () => {
    online(true);
    list([], { fallback: "slow", readFailed: true });
    expect(screen.getByText(t("shared.offlineManifest.list.unansweredEmpty"))).toBeVisible();
    expect(screen.getByText(t("shared.offlineManifest.single.readFailedHint"))).toBeVisible();
  });

  it("says another shop's changes still wait on this device", () => {
    list([], { foreignPendingChanges: true });
    expect(screen.getByText(foreign)).toBeVisible();
  });
});

describe("how fresh the saved copies are", () => {
  it("says every copy is recent, with no pill on any row", () => {
    list([copy(), copy({ tripId: "trip-2" })]);
    expect(screen.getByText(allCurrent)).toBeVisible();
    expect(screen.queryByText(t("shared.offlineManifest.list.refreshBeforeRelying"))).toBeNull();
    expect(screen.queryByText(t("shared.offlineManifest.list.expiredViewOnly"))).toBeNull();
  });

  it("counts aging, stale and expired copies and marks only those rows", () => {
    list([
      copy(),
      copy({ tripId: "aging", age: 60 * MINUTE }),
      copy({ tripId: "stale", age: 5 * 60 * MINUTE }),
      copy({ tripId: "expired", expired: true }),
    ]);
    expect(screen.getByText(needRefresh(3))).toBeVisible();
    expect(screen.queryByText(allCurrent)).toBeNull();
    expect(screen.getAllByText(t("shared.offlineManifest.list.refreshBeforeRelying"))).toHaveLength(
      2,
    );
    const expiredRow = screen.getByText("Trip expired").closest("a");
    expect(expiredRow).toHaveTextContent(t("shared.offlineManifest.list.expiredViewOnly"));
    expect(expiredRow).not.toHaveTextContent(t("shared.offlineManifest.list.refreshBeforeRelying"));
    const agingRow = screen.getByText("Trip aging").closest("a");
    expect(agingRow).toHaveTextContent(t("shared.offlineManifest.list.refreshBeforeRelying"));
    expect(screen.getByText("Trip trip-1").closest("a")).not.toHaveTextContent(
      t("shared.offlineManifest.list.refreshBeforeRelying"),
    );
  });

  it("counts a recently saved copy that has expired", () => {
    list([copy({ expired: true })]);
    expect(screen.getByText(needRefresh(1))).toBeVisible();
  });

  it("says nothing of freshness on an unanswered list whose copies are recent", () => {
    online(true);
    list([copy()], { fallback: "slow" });
    expect(screen.queryByText(allCurrent)).toBeNull();
  });

  it("still asks for a refresh on an unanswered list", () => {
    online(true);
    list([copy({ age: 60 * MINUTE })], { fallback: "slow" });
    expect(screen.getByText(needRefresh(1))).toBeVisible();
  });

  it.each([
    ["another shop's changes wait", { foreignPendingChanges: true }],
    [
      "notes were taken off marks",
      { message: t("shared.offlineManifest.reconcile.noteRemovedList") },
    ],
  ])("does not call the copies recent when %s", (_, props) => {
    list([copy()], props);
    expect(screen.queryByText(allCurrent)).toBeNull();
  });

  it("still asks for a refresh when another shop's changes wait", () => {
    list([copy({ age: 60 * MINUTE })], { foreignPendingChanges: true });
    expect(screen.getByText(needRefresh(1))).toBeVisible();
    expect(screen.getByText(foreign)).toBeVisible();
  });

  it("says nothing of another shop's changes when none wait", () => {
    list([copy()]);
    expect(screen.queryByText(foreign)).toBeNull();
  });
});

describe("whose copies these are", () => {
  it("names one shop once, in the header", () => {
    list([copy(), copy({ tripId: "trip-2" })]);
    expect(screen.getByText("Blue Mantis Divers")).toBeVisible();
    expect(screen.getByText("Trip trip-1").closest("a")).not.toHaveTextContent(
      "Blue Mantis Divers",
    );
  });

  it("names each row's shop when two shops' copies sit side by side", () => {
    list([copy(), copy({ tripId: "trip-2", shop: "Coral Cove" })]);
    expect(screen.getByText("Trip trip-1").closest("a")).toHaveTextContent("Blue Mantis Divers ·");
    expect(screen.getByText("Trip trip-2").closest("a")).toHaveTextContent("Coral Cove ·");
    expect(screen.getAllByText(/Blue Mantis Divers/)).toHaveLength(1);
  });
});

describe("roll calls that still wait for signal", () => {
  it("warns when any one saved copy holds one", () => {
    const waiting = copy({ tripId: "trip-2" });
    waiting.events.push({
      clientEventId: "evt-1",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: waiting.snapshot.savedAt,
      tripId: "trip-2",
      bookingId: "b-priya",
      checkpoint: "departure",
      status: "boarded",
      occurredAt: waiting.snapshot.savedAt,
      syncStatus: "pending",
    });
    list([copy(), waiting]);
    expect(
      screen.getByText(t("shared.offlineManifest.reconcile.pendingExpiryWarning")),
    ).toBeVisible();
  });
});
