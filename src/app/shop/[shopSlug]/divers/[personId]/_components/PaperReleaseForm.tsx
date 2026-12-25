import { PaperWaiverControl } from "@/app/shop/[shopSlug]/_components/PaperWaiverControl";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { markWaiverInPersonAction } from "../waiver-actions";
import type { DiverProfile } from "./shared";

const PAPER_RELEASE_WORDS = [
  "shared.paperWaiver",
  "shared.guardian.relationshipOption",
  "words.busy.recording",
  "words.dismiss.neverMind",
  "divers.notices.waiverMedicalAttestation",
  "divers.notices.waiverGuardianName",
  "divers.notices.waiverIdentityUnconfirmed",
  "divers.notices.waiverError",
] as const;

/**
 * "Mark signed on paper" on the diver's own record. A minor's release names its co-signer, measured
 * on the day the staffer records it. `offersNamesake` stays off: that tick attests the staffer
 * watched two people sign, and this door is for paper handed over earlier or away from the counter.
 */
export function PaperReleaseForm({
  diver,
  personId,
  locale,
  timezone,
  defaultOpen,
}: {
  diver: DiverProfile;
  personId: string;
  locale: string;
  timezone: string;
  defaultOpen: boolean;
}) {
  return (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={PAPER_RELEASE_WORDS}>
      <PaperWaiverControl
        action={markWaiverInPersonAction.bind(null, personId)}
        surface="diver"
        requiresGuardian={guardianSignatureRequired(
          diver.person.dateOfBirth,
          signingDate(nowDate(), timezone),
          diver.minorDeclared,
        )}
        variant="secondary"
        className=""
        defaultOpen={defaultOpen}
      />
    </StaffIntlProvider>
  );
}
