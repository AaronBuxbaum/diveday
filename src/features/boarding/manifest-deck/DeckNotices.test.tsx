// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  controls,
  diver,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import { OfflineDeckSafety, OtherPhonesLater } from "./DeckNotices";
import { offlineTripView } from "./trip-view";

afterEach(cleanup);

type SavedManifest = ReturnType<typeof savedCopy>["snapshot"]["manifests"][number];

function draw(
  edit: (manifest: SavedManifest, savedAt: string) => void,
  checkpoint: "departure" | "after_dive_1" = "departure",
  ctx = controls(),
) {
  const copy = savedCopy();
  const manifest = copy.snapshot.manifests[0];
  if (!manifest) throw new Error("the fixture carries a manifest");
  manifest.checkpoint = checkpoint;
  edit(manifest, copy.snapshot.savedAt);
  const view = offlineTripView(withSavedEnvelope(copy), checkpoint);
  if (!view) throw new Error("the fixture carries a manifest");
  return render(<OfflineDeckSafety view={view} controls={ctx} />);
}

describe("the decompression reminder on the offline Deck", () => {
  const words = offlineManifestTranslator(DEFAULT_DIVER_LOCALE)("manifest.decompressionReminder");

  it("shows once on a marked departure with divers", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = true;
    });
    expect(screen.getAllByText(words)).toHaveLength(1);
  });

  it("is silent on a trip within no-deco limits", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = false;
    });
    expect(screen.queryByText(words)).toBeNull();
  });

  it("is silent for snorkelers and riders only, with no guide in the water", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = true;
      m.crew = [{ id: "c", fullName: "Cal", roles: ["captain"] }];
      m.divers = [{ ...diver("b1", "Sam"), participantType: "snorkeler" }];
    });
    expect(screen.queryByText(words)).toBeNull();
  });

  it("shows for a divemaster beside snorkelers only", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = true;
      m.divers = [{ ...diver("b1", "Sam"), participantType: "snorkeler" }];
    });
    expect(screen.getAllByText(words)).toHaveLength(1);
  });

  it("is silent once the last diver is released", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = true;
      m.crew = [];
      m.divers = [{ ...diver("b1", "Sam"), notHere: true }];
    });
    expect(screen.queryByText(words)).toBeNull();
  });

  it("is silent after a dive", () => {
    draw((m) => {
      m.trip.exceedsNoDecoLimits = true;
    }, "after_dive_1");
    expect(screen.queryByText(words)).toBeNull();
  });
});

for (const locale of ["en-US", "es-ES"] as const) {
  describe(`the certified total warning on the offline Deck (${locale})`, () => {
    it("states actual persons and limit in danger ink", () => {
      const t = offlineManifestTranslator(locale);
      draw(
        (m, savedAt) => {
          m.trip.certifiedTotalPersons = 2;
          const aboard = { state: "boarded" as const, occurredAt: savedAt, recordedByName: "Cap" };
          m.divers = m.divers.map((d) => ({ ...d, rollCall: aboard }));
          m.divers.push(diver("awaiting-passenger", "Awaiting Passenger"));
          m.summary.totalDivers = m.divers.length;
          m.crew = m.crew.map((member) => ({ ...member, rollCall: aboard }));
        },
        "departure",
        { ...controls(), t, locale },
      );
      const warning = screen.getByText(
        t("manifest.headCountOverTotalPersonsAboard", { aboard: 3, limit: 2 }),
      );
      expect(warning).toHaveAttribute("role", "status");
      expect(warning).toHaveClass("text-danger", "border-danger", "bg-danger-tint");
    });
  });
}

describe("the mixed-training depth check on the offline Deck", () => {
  it("shows from a saved mixed-training manifest", () => {
    draw((m) => {
      if (!m.divers[0] || !m.divers[1]) throw new Error("divers missing");
      m.divers[0].trainingDive = { courseTitle: "Intro", instructorAboard: false, intro: true };
      m.divers[1].trainingDive = {
        courseTitle: "Open Water",
        instructorAboard: false,
        intro: false,
      };
    });
    expect(screen.getByText(/intro program’s depth limit/)).toBeVisible();
  });

  it("leaves a held seat's course out", () => {
    draw((m) => {
      if (!m.divers[0] || !m.divers[1]) throw new Error("divers missing");
      m.divers[0].readiness = {
        status: "blocked",
        blockers: [{ code: "identity_unconfirmed", text: "Confirm identity" }],
      };
      m.divers[0].trainingDive = { courseTitle: "Intro", instructorAboard: false, intro: true };
      m.divers[1].trainingDive = {
        courseTitle: "Open Water",
        instructorAboard: false,
        intro: false,
      };
    });
    expect(screen.queryByText(/intro program’s depth limit/)).not.toBeInTheDocument();
  });
});

describe("what the other phones know", () => {
  const { t } = controls();
  const marked = (syncStatus: "pending" | "synced") => {
    const copy = savedCopy();
    copy.events = [
      {
        bookingId: "b1",
        status: "boarded",
        clientEventId: "mark-1",
        tripId: "trip",
        checkpoint: "departure",
        snapshotId: copy.snapshot.snapshotId,
        snapshotSavedAt: copy.snapshot.savedAt,
        occurredAt: copy.snapshot.savedAt,
        syncStatus,
      },
    ] as typeof copy.events;
    const view = offlineTripView(withSavedEnvelope(copy), "departure");
    if (!view) throw new Error("the fixture carries a manifest");
    return view;
  };

  it("says they are behind while a mark waits on this phone", () => {
    render(<OtherPhonesLater view={marked("pending")} t={t} />);
    expect(screen.getByText(t("manifest.deck.otherPhonesLater"))).toBeVisible();
  });

  it("says so while one of several marks waits", () => {
    const view = marked("pending");
    view.envelope.events.push({
      ...view.envelope.events[0],
      clientEventId: "mark-2",
      syncStatus: "applied",
    });
    render(<OtherPhonesLater view={view} t={t} />);
    expect(screen.getByText(t("manifest.deck.otherPhonesLater"))).toBeVisible();
  });

  it("says nothing once every mark has been sent", () => {
    const { container } = render(<OtherPhonesLater view={marked("synced")} t={t} />);
    expect(container).toBeEmptyDOMElement();
  });
});
