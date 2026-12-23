export type SavedEnvelope = {
  snapshot: {
    shop: { slug: string; name: string };
    snapshotId: string;
    savedAt: string;
    expiresAt: string;
    manifests: Array<{ divers: Array<{ bookingId: string }> }>;
  };
  events: unknown[];
};
