// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { setOfflineBlobStore } from "@/lib/offline-blob-store";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { OfflineDeckDelivery } from "./DeckNotices";
import { controls, view } from "./section-fixtures";

let store: ReturnType<typeof memoryBlobStore>;

beforeEach(() => {
  store = memoryBlobStore();
  setOfflineBlobStore(store);
});
afterEach(() => {
  cleanup();
  setOfflineBlobStore(undefined);
});

for (const locale of ["en-US", "es-ES"] as const) {
  describe(`the eviction notice on the offline Deck (${locale})`, () => {
    const t = offlineManifestTranslator(locale);
    const words = t("manifest.deck.storageMayClear");

    it("says the device may clear saved boats when it refused to keep them", async () => {
      await store.writeMeta("storage-persistence", "refused");
      render(<OfflineDeckDelivery view={view()} controls={{ ...controls(), t, locale }} />);
      expect(await screen.findByText(words)).toBeVisible();
    });

    it("is silent when the device agreed or has not been asked", async () => {
      await store.writeMeta("storage-persistence", "granted");
      const { unmount } = render(
        <OfflineDeckDelivery view={view()} controls={{ ...controls(), t, locale }} />,
      );
      await Promise.resolve();
      expect(screen.queryByText(words)).toBeNull();
      unmount();
      await store.writeMeta("storage-persistence", undefined);
      render(<OfflineDeckDelivery view={view()} controls={{ ...controls(), t, locale }} />);
      await Promise.resolve();
      expect(screen.queryByText(words)).toBeNull();
    });
  });
}
