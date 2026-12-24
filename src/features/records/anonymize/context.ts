import type { ProcessorErasureObligation } from "@/db/schema/index";
import type { Email } from "@/lib/people/email";

export type ScrubContext = {
  shopId: string;
  personId: string;
  actorPersonId: string;
  fullName: string;
  email: Email | null;
  phone: string | null;
  deletedAt: Date;
  now: Date;
};

export type ScrubResult = {
  queuedMediaDeletions: number;
  raisedMediaDeletionIds: string[];
  /** The obligation rows this scrub created — the caller attempts them post-commit. */
  raisedProcessorErasures: ProcessorErasureObligation[];
  /** The diver's address was the shop's bookkeeper's; the caller tells the owners post-commit. */
  bookkeeperCleared: boolean;
};

/** What every sweep reads beside the diver. */
export type ScrubSectionContext = ScrubContext & {
  bookingIds: string[];
  /** `mergedIntoChain`, read once for the whole erasure. */
  mergedShellIds: string[];
  owned: boolean;
  retire: (
    kind: "recap_photo" | "waiver_document" | "payment_receipt" | "staff_profile",
    url: string | null,
  ) => Promise<void>;
  found: { bookkeeperCleared: boolean };
  /**
   * Read before `scrubWaiverRecords` nulls them, for the bounce and delivery-log sweeps. Leaves out an
   * address still held for anyone else in the shop.
   */
  guardianEmails: string[];
};
