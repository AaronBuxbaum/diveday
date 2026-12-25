/** DiveDay's own answer to one roll-call tap. `unanswered`: it may or may not have landed, so the tap is kept and sent again. */
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";

export type RollCallResult =
  | {
      ok: true;
      observedAt?: string;
      eventId: string;
      status: RollCallEventStatus;

      snapshotRevision?: number;
    }
  | { ok: false; reason: "not_ready" | "boat_full" | "superseded" | "error" | "unanswered" }
  | null;

export type RollCallAction = (prev: RollCallResult, formData: FormData) => Promise<RollCallResult>;
