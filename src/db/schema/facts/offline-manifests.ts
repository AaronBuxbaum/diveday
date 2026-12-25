import type * as tables from "../offline-manifests";
import type { TableFactsOf } from "./table-facts";

export const offlineManifestsFacts = {
  offlineManifestSnapshotRevisions: {
    retention: {
      outside:
        "monotone per-trip ordering with no person data; a reset while stale device copies exist could let an older response win",
    },
    export: { excluded: "monotone device-snapshot ordering machinery, not a shop record" },
  },
  offlineReviewRefusals: {
    retention: {
      unbounded:
        "Random confirmation IDs with no roster or note; removing a refusal would allow the same delayed request to write after a no-write receipt. The shop delete cascades it. The refusal contract requires this until a separately verified expiry protocol makes pruning safe.",
    },
    export: { excluded: "internal no-write receipt fence, not portable shop data" },
  },
} satisfies TableFactsOf<typeof tables>;
