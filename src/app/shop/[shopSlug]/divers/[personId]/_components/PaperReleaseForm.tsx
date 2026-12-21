import { PaperWaiverControl } from "@/components/PaperWaiverControl";
import { paperWaiverCopy } from "@/components/paper-waiver-copy";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { markWaiverInPersonAction } from "../waiver-actions";
import type { DiverProfile } from "./shared";

/**
 * "Mark signed on paper" on the diver's own record. A minor's release names its co-signer, measured
 * on the day the staffer records it. `offersNamesake` stays off: that tick attests the staffer
 * watched two people sign, and this door is for paper handed over earlier or away from the counter.
 */
export function PaperReleaseForm({
  diver,
  personId,
  t,
  timezone,
  defaultOpen,
}: {
  diver: DiverProfile;
  personId: string;
  t: StaffTranslator;
  timezone: string;
  defaultOpen: boolean;
}) {
  return (
    <PaperWaiverControl
      action={markWaiverInPersonAction.bind(null, personId)}
      copy={paperWaiverCopy(t, "diver")}
      requiresGuardian={guardianSignatureRequired(
        diver.person.dateOfBirth,
        signingDate(nowDate(), timezone),
        diver.minorDeclared,
      )}
      variant="secondary"
      className=""
      defaultOpen={defaultOpen}
    />
  );
}
