// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { OfflineEmergencyReference } from "./EmergencyReference";

afterEach(cleanup);

for (const locale of ["en-US", "es-ES"] as const) {
  const t = offlineManifestTranslator(locale);

  it(`shows the shop's own emergency numbers with no signal (${locale})`, () => {
    render(
      <OfflineEmergencyReference
        t={t}
        reference={{
          ...EMPTY_EMERGENCY_REFERENCE,
          lines: [{ label: "Chamber", phone: "555-0100" }],
          shoreContact: "Dana on the dock",
          plan: "Oxygen, then call.",
        }}
      />,
    );
    expect(screen.getByText(t("manifest.emergency.heading"))).toBeVisible();
    expect(screen.getByText("555-0100")).toBeVisible();
    expect(document.body).toHaveTextContent(t("manifest.emergency.shoreContactLabel"));
    expect(document.body).toHaveTextContent("Dana on the dock");
    expect(document.body).toHaveTextContent("Oxygen, then call.");
  });

  it(`says so when the shop recorded none (${locale})`, () => {
    render(<OfflineEmergencyReference t={t} reference={EMPTY_EMERGENCY_REFERENCE} />);
    expect(screen.getByText(t("manifest.emergency.empty"))).toBeVisible();
  });

  it(`leaves out a working channel the boat never recorded (${locale})`, () => {
    render(
      <OfflineEmergencyReference
        t={t}
        reference={{
          ...EMPTY_EMERGENCY_REFERENCE,
          boat: { name: "Mantis I", callSign: "WDM2201", mmsi: null, workingChannel: null },
        }}
      />,
    );
    expect(document.body).toHaveTextContent("WDM2201");
    expect(screen.queryByText(t("manifest.emergency.workingChannelNotRecorded"))).toBeNull();
  });
}
