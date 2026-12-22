import { DecompressionReminder } from "@/components/DecompressionReminder";
import { MixedTrainingDepthWarning } from "@/components/MixedTrainingDepthWarning";
import { sectionCardClass } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { rollCallCheckpointText } from "@/i18n/manifest-labels";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { crewDives, needsDecompressionCardReminder } from "@/lib/safety/decompression-reminder";
import { mixedTrainingDepthAdvisory } from "@/lib/training/training-mark";
import { scopedId } from "@/lib/trips/element-id";
import { DiverRollCallRow } from "./DiverRollCallRow";
import type { DiverRollCallContext } from "./diver-roll-call-context";
import { PrintedMedicalAlertsNote } from "./PrintedMedicalAlertsNote";

/** The diver half of the head count on the packet's paper: every active booking, one row each. */
export function DiverRollCall({ context }: { context: DiverRollCallContext }) {
  const { idPrefix, divers: rosterDivers, checkpoint, isDeparture, locale, t } = context;
  // **A held seat shows the seat, not the matched person** (H-20260916-unconfirmed-identity-withhold-cost):
  // everything below, on screen and on paper, reads the withheld row,
  // so no capsule, fact block or shared advisory can reach past it.
  const divers = rosterDivers.map(withholdHeldSeatParticulars);
  // At the dock only: after a dive the people are out of the water and the
  // plan is behind them. The printed packet is the departure sheet, so paper keeps it.
  const showsDecompressionReminder =
    isDeparture &&
    needsDecompressionCardReminder({
      exceedsNoDecoLimits: context.exceedsNoDecoLimits,
      seats: divers.map((diver) => ({
        participantType: diver.participantType,
        released: Boolean(diver.notHere || diver.turnedAway),
      })),
      divingCrew: crewDives(context.crew),
    });
  return (
    <section id={scopedId(idPrefix, "roll-call-list")}>
      <h2 className={SECTION_TITLE_CLASS}>
        {t("manifest.checkpointRollCallHeading", {
          checkpoint: rollCallCheckpointText(t, checkpoint),
        })}
      </h2>
      {showsDecompressionReminder ? (
        <DecompressionReminder text={t("manifest.decompressionReminder")} />
      ) : null}
      <MixedTrainingDepthWarning
        show={mixedTrainingDepthAdvisory(
          divers.flatMap((diver) =>
            !diver.identityWithheld && diver.trainingDive ? [diver.trainingDive] : [],
          ),
        )}
        t={t}
      />
      {/* Only on a packet printed with the medical alerts. */}
      {context.printedMedicalAlerts && context.printedMedicalAlerts.texts.size > 0 ? (
        <PrintedMedicalAlertsNote
          printed={context.printedMedicalAlerts}
          divers={divers}
          locale={locale}
          timezone={context.timezone}
          t={t}
        />
      ) : null}
      {/* Block layout, never flex: it is what browsers fragment reliably across printed pages. */}
      <ul className={sectionCardClass({ padding: "none", className: "mt-3" })}>
        {divers.map((diver, index) => (
          <DiverRollCallRow key={diver.bookingId} context={context} diver={diver} index={index} />
        ))}
      </ul>
    </section>
  );
}
