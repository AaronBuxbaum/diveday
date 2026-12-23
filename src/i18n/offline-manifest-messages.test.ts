import { describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "./offline-manifest-messages";
import { staffSoulsOnBoardLine } from "./staff-participant-labels";

describe("the offline manifest's message bundle", () => {
  it("resolves the real passenger split and overlapping-role copy through the narrow bundle", () => {
    for (const locale of ["en-US", "es-ES"]) {
      const t = offlineManifestTranslator(locale);
      const line = staffSoulsOnBoardLine(
        t,
        { totalDivers: 6, byType: { diver: 3, snorkeler: 2, rider: 1 } },
        2,
        7,
      );
      expect(line).toContain("7");
      expect(line).not.toContain("manifest.");
      expect(line).not.toContain("participants.");
    }
  });

  it("resolves a key from each of the two, in both locales", () => {
    for (const locale of ["en-US", "es-ES"]) {
      const t = offlineManifestTranslator(locale);
      // Real keys this surface renders, one per namespace. The emergency card
      // — the chamber, the dive-accident hotline, the shore contact and the
      // plan — is the single block on this page most worth resolving in the
      // reader's own language, and it lives in `manifest`.
      expect(t("shared.readiness.status.ready")).not.toContain("shared.");
      expect(t("manifest.diverFactsSummary")).not.toContain("manifest.");
      expect(t("manifest.emergency.heading")).not.toContain("manifest.");
    }
  });

  /**
   * **The bundle is narrow at runtime, not just at build time.** `gear.title`
   * is a real key in a real staff namespace this module does not ship, so
   * resolving it must fail. It throws rather than falling back because
   * `translatorOnError` rethrows outside production by design.
   *
   * The key has to exist for this to prove anything: an earlier version probed
   * `gear.heading`, which is in no namespace at all, so it threw whether or not
   * `gear` was shipped and asserted nothing.
   */
  it("cannot resolve a namespace it does not ship", () => {
    const t = offlineManifestTranslator("en-US");
    expect(t("shared.readiness.status.ready")).toBeTruthy();
    // @ts-expect-error the key names a namespace this bundle does not ship
    expect(() => t("gear.title")).toThrow(/MISSING_MESSAGE/);
  });
});
