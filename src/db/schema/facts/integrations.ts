import type * as tables from "../integrations";
import type { TableFactsOf } from "./table-facts";

export const integrationsFacts = {
  shopBackupDestinations: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: {
      excluded:
        "the shop's sealed S3 credential and linkage to storage it already owns (ADR 20260804-shop-owned-backup-export)",
    },
  },
  shopBackupDeliveries: {
    retention: {
      outside: "one row per backup attempt, finished in place; nobody has decided a window",
    },
    export: { excluded: "operational plumbing about the export process, not a shop record" },
  },
  shopBackupDeliveryClaims: {
    retention: "window",
    export: { excluded: "scheduler machinery, not portable shop data" },
  },
  platformBackupProgress: {
    retention: {
      outside: "one mutable per-shop checkpoint, replaced on attempts and deleted with its shop",
    },
    export: { excluded: "scheduler machinery, not portable shop data" },
  },
  shopIntegrations: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
  },
  integrationOauthStates: {
    retention: "window",
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
    people: {
      personId: {
        kind: "login",
        merge: "leave",
        why: "ephemeral staff OAuth state, consumed within minutes",
        erase: "keep",
      },
    },
  },
  integrationEvents: {
    retention: "window",
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
  },
  integrationDeliveries: {
    retention: { outside: "cascades with its integration event, which has the window" },
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
  },
  integrationSyncRecords: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
  },
} satisfies TableFactsOf<typeof tables>;
