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
    erasure: { outside: "where the shop sends its own backups, and the sealed key to get there" },
  },
  shopBackupDeliveries: {
    retention: {
      outside: "one row per backup attempt, finished in place; nobody has decided a window",
    },
    export: { excluded: "operational plumbing about the export process, not a shop record" },
    erasure: { outside: "whether one of those bundles arrived: a period key, byte count, status" },
  },
  shopBackupDeliveryClaims: {
    retention: "window",
    export: { excluded: "scheduler machinery, not portable shop data" },
    erasure: {
      outside:
        "one per-shop scheduler lease for platform backups, with no diver identity; it is deleted with its shop",
    },
  },
  platformBackupProgress: {
    retention: {
      outside: "one mutable per-shop checkpoint, replaced on attempts and deleted with its shop",
    },
    export: { excluded: "scheduler machinery, not portable shop data" },
    erasure: {
      outside:
        "one per-shop operational checkpoint for attempts, successes and leases, with no diver identity; it is deleted with its shop",
    },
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
    erasure: {
      outside: "a provider connection the shop made, and the sealed credentials behind it",
    },
  },
  integrationOauthStates: {
    retention: "window",
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
    erasure: {
      kept: "a single-use OAuth handshake bound to the staff member who started it and expiring in minutes",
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
    erasure: {
      outside:
        "the outbox a shop’s own integrations read. `entity_id` points at a row rather than copying it, and `payload` is built at delivery from the current record — which is the erased one by then",
    },
  },
  integrationDeliveries: {
    retention: { outside: "cascades with its integration event, which has the window" },
    export: {
      excluded:
        "provider linkage (credentials, retry state, external ids) that cannot be restored into another merchant or shop",
    },
    erasure: { outside: "whether one of those events reached the provider, and the error if not" },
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
    erasure: {
      outside:
        "the map from a DiveDay row to the provider’s own object, which is what stops a second QuickBooks Customer being created for a diver already synced (issue #1015). Ids on both sides; Square additionally keeps currency, amounts, location and a receipt number as minimal receipt evidence, never names, contacts or card details",
    },
  },
} satisfies TableFactsOf<typeof tables>;
