import type * as tables from "../notifications";
import type { TableFactsOf } from "./table-facts";

export const notificationsFacts = {
  shopContactEmailConfirmationTokens: {
    retention: "window",
    export: { excluded: "a bearer credential, never exported" },
  },
  notificationDeliveries: { retention: "window", export: "file" },
  emailBounces: {
    retention: "window",
    export: { excluded: "DiveDay's own record of mail SES bounced, for debugging delivery" },
    people: {
      sentByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer's action sent the mail that bounced",
      },
    },
  },
  notificationSendQueue: {
    retention: "window",
    export: { excluded: "operational retry state, not a shop record" },
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who tapped Send on a held send; the hold lives eight seconds and settles to null",
      },
      recipientPersonId: {
        kind: "subject",
        merge: "delete",
        why: "sealed retries retain the source subject and cannot transfer authority",
        erase: "delete",
        eraseIn: "scrubPersonRecord",
        export: "withheld",
        exportWhy: "sealed retry state; what was delivered is in notification_deliveries.csv",
      },
    },
  },
  notificationRateLimitState: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "provider coordination, not a shop record" },
  },
  inboundMessages: {
    retention: "window",
    export: "file",
    // Inbox messages move to the surviving record (ADR 20260907-two-way-inbox).
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubInbox",
        export: "own",
      },
    },
  },
  staffReplies: {
    retention: "window",
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubInbox",
        export: "own",
      },
      sentByPersonId: { kind: "actor", merge: "leave", why: "which staffer wrote the reply" },
    },
  },
  shopWhatsappAccounts: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: {
      excluded: "the shop's sealed Meta access token and linkage useless outside that Meta account",
    },
  },
  smsOptOuts: {
    retention: {
      outside:
        "the texting number's STOP list; aging one out would resume texting someone who said stop (ADR 20261007-sms-stop-and-help)",
    },
    export: {
      excluded:
        "the platform texting number's STOP list, not one shop's record (ADR 20261007-sms-stop-and-help)",
    },
  },
  pushSubscriptions: {
    retention: "window",
    export: {
      excluded:
        "a credential to push to one device, meaningless in another system (ADR 20260804-manifest-web-push)",
    },
    people: {
      personId: { kind: "login", merge: "refuse", erase: "delete", eraseIn: "scrubPersonRecord" },
    },
  },
  whatsAppDeliveredUsage: { retention: "window", export: "file" },
} satisfies TableFactsOf<typeof tables>;
