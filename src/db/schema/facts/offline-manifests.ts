import type * as tables from "../offline-manifests";
import type { TableFactsOf } from "./table-facts";

export const offlineManifestsFacts = {
  offlineManifestSnapshotRevisions: {
    retention: {
      outside:
        "monotone per-trip ordering with no person data; a reset while stale device copies exist could let an older response win",
    },
    export: { excluded: "monotone device-snapshot ordering machinery, not a shop record" },
    erasure: {
      kept: "a revision counter per departure that tells an offline manifest it is stale; it holds no manifest and no person",
    },
  },
  manifestRevisions: {
    retention: {
      outside:
        "one counter per departure with no person data; deleted with the departure or the shop",
    },
    export: { excluded: "change-signal machinery for open screens, not a shop record" },
    erasure: {
      kept: "a count of changes per departure that tells an open manifest to read again; it holds no manifest and no person",
    },
  },
  offlineReviewRefusals: {
    retention: {
      unbounded:
        "Random confirmation IDs with no roster or note; removing a refusal would allow the same delayed request to write after a no-write receipt. The shop delete cascades it. The refusal contract requires this until a separately verified expiry protocol makes pruning safe.",
    },
    export: { excluded: "internal no-write receipt fence, not portable shop data" },
    erasure: {
      outside:
        "random confirmation IDs that prevent a refused write, with no subject, roster or note; deleted with the shop",
    },
  },
} satisfies TableFactsOf<typeof tables>;
