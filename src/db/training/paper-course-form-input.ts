export type PaperCourseFormInput = {
  shopId: string;
  bookingId: string;
  formId: string;
  recordedByPersonId: string;
  paperCopyConfirmed: boolean;
  /** The date written on the paper, `YYYY-MM-DD`, when the staffer gave one. */
  signedOn?: string;
  guardian?: { name: string; relationship: string; namesakeAttested?: boolean };
  now?: Date;
};

export const PAPER_COPY_UNCONFIRMED = {
  student: null,
  outcome: { ok: false, reason: "paper_copy_unconfirmed" },
} as const;
