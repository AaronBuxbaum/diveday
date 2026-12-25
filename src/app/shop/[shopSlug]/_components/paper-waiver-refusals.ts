import type { NoticeTone } from "@/components/ui/tone";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { PaperWaiverRefusal } from "@/lib/waivers/paper-waiver-form";

/**
 * Which surface is asking, because the words differ by more than tone: a
 * namesake family at the counter or on the roster is told to tick the
 * confirmation on the form in front of them, and the same family reached from
 * the diver's record is sent to the counter, because the tick asserts in the
 * first person that the staffer watched two people sign and nobody reading a
 * scanned PDF in February did (`PaperWaiverControl`'s `offersNamesake`).
 */
export type PaperWaiverSurface = "roster" | "diver";

/**
 * Every refusal the form can say, in each surface's own words.
 *
 * **These are the keys the three page-level notice tables already used** —
 * `TripNoticeBanner.tsx`, the counter's page (since folded into the Trip page)
 * and `src/lib/people/diver-notices.ts` — read
 * from here now that the refusal lands in the form instead of the banner. The
 * tones come across unchanged with them: the medical attestation is a
 * `warning` on the counter and the diver's record and a `danger` on the roster,
 * which is what shipped, and this table is not the place to reopen it.
 */
export const PAPER_WAIVER_REFUSALS: Record<
  PaperWaiverSurface,
  Record<PaperWaiverRefusal, { key: StaffMessageKey; tone: NoticeTone }>
> = {
  roster: {
    medical_attestation: { key: "trips.notices.waiverMedicalAttestation", tone: "danger" },
    guardian_name: { key: "trips.notices.waiverGuardianName", tone: "danger" },
    identity_unconfirmed: { key: "trips.notices.waiverIdentityUnconfirmed", tone: "danger" },
    awaits_physician: { key: "shared.paperWaiver.awaitsPhysician", tone: "danger" },
    error: { key: "trips.notices.waiverError", tone: "danger" },
  },
  diver: {
    medical_attestation: { key: "divers.notices.waiverMedicalAttestation", tone: "warning" },
    guardian_name: { key: "divers.notices.waiverGuardianName", tone: "danger" },
    // This surface attests for a *person*, never a seat, so `bookingSigner` —
    // the only reader of the flag — is never reached from here. The words exist
    // because the table is total and a refusal with no sentence renders nothing;
    // they point at the seat, which is where the confirm lives.
    identity_unconfirmed: { key: "divers.notices.waiverIdentityUnconfirmed", tone: "danger" },
    awaits_physician: { key: "shared.paperWaiver.awaitsPhysician", tone: "danger" },
    error: { key: "divers.notices.waiverError", tone: "danger" },
  },
};
