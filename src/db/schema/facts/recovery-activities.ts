import type * as tables from "../recovery-activities";
import type { TableFactsOf } from "./table-facts";

export const recoveryActivitiesFacts = {
  recoveryActivities: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
  },
  recoveryActivityOffers: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
  },
  recoveryActivityParticipants: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
  },
  recoveryActivityEvents: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
