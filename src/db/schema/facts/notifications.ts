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
  },
  notificationSendQueue: {
    retention: "window",
    export: { excluded: "operational retry state, not a shop record" },
  },
  notificationRateLimitState: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "provider coordination, not a shop record" },
  },
  inboundMessages: { retention: "window", export: "file" },
  staffReplies: { retention: "window", export: "file" },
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
  },
  whatsAppDeliveredUsage: { retention: "window", export: "file" },
} satisfies TableFactsOf<typeof tables>;
