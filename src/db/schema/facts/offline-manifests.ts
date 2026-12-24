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
    retention: "unbounded",
    export: { excluded: "internal no-write receipt fence, not portable shop data" },
  },
} satisfies TableFactsOf<typeof tables>;
