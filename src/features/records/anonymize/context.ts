import type { ProcessorErasureObligation } from "@/db/schema/index";

export type ScrubContext = {
  shopId: string;
  personId: string;
  actorPersonId: string;
  fullName: string;
  email: string | null;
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

/**
 * What every sweep reads beside the diver: their bookings on this shop, read
 * once, and the one way to retire a stored document so the queued count stays
 * a single number.
 */
export type ScrubSectionContext = ScrubContext & {
  bookingIds: string[];
  /**
   * Every record merged into this diver, read once for the whole erasure
   * (`mergedIntoChain`): the sweeps that also clear a merged-away shell's rows
   * take it from here instead of walking the chain again.
   */
  mergedShellIds: string[];
  /** Whether the diver holds any booking here — the guard on every booking sweep. */
  owned: boolean;
  retire: (
    kind: "recap_photo" | "waiver_document" | "payment_receipt" | "staff_profile",
    url: string | null,
  ) => Promise<void>;
  /** What a sweep found that the caller acts on after the commit. */
  found: { bookkeeperCleared: boolean };
  /**
   * The distinct lower-cased guardian addresses on this diver's releases here,
   * read before `scrubWaiverRecords` nulls them, so the bounce and delivery-log
   * sweeps in `scrubPiiBlob` can take them too. Leaves out an
   * address still held for anyone else in the shop. Empty for an adult.
   */
  guardianEmails: string[];
};
