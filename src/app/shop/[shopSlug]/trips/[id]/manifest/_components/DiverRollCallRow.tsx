import { rollCallLabelText } from "@/i18n/manifest-labels";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { rollCallLabel } from "@/lib/boarding/manifests";
import { diverRowId, scopedId } from "@/lib/trips/element-id";
import { diverCapsule, diverTypeBadge } from "./DiverRowCapsule";
import { DiverRowPrint } from "./DiverRowPrint";
import { DiverRowTrigger } from "./DiverRowTrigger";
import type { DiverRollCallContext } from "./diver-roll-call-context";
import { diverRowState } from "./diver-row-state";
import {
  PAPER_ROW_CLASS,
  paperRowTone,
  ROLL_CALL_ROW_CLASS,
  rollCallRuleClass,
} from "./roll-call-rows";

/** One diver on the packet's paper: the name line, then every fact in the open. */
export function DiverRollCallRow({
  context,
  diver,
  index,
}: {
  context: DiverRollCallContext;
  diver: TripManifest["divers"][number];
  /** The row's position in the roster — the rail numbering. */
  index: number;
}) {
  const { checkpoint, isDeparture, locale, timezone, buddyTeamLabel, t } = context;
  const state = diverRowState(diver, checkpoint, isDeparture, timezone);
  const { rc, recordedTone, blockedAtDock } = state;
  return (
    <li
      id={scopedId(context.idPrefix, diverRowId(diver.bookingId))}
      data-print-critical={recordedTone === "notBackAboard" || blockedAtDock ? "" : undefined}
      className={`${ROLL_CALL_ROW_CLASS} ${paperRowTone(recordedTone, blockedAtDock)}`}
    >
      <div className={rollCallRuleClass(index === 0)}>
        <div data-roll-call-name="" className={PAPER_ROW_CLASS}>
          <DiverRowTrigger
            diver={diver}
            index={index}
            capsule={diverCapsule(diver, state, t)}
            typeBadge={diverTypeBadge(diver, t)}
            lateAt={state.lateAt}
            checkedInAtDesk={state.checkedInAtDesk}
            locale={locale}
            timezone={timezone}
            t={t}
          />
        </div>
        <DiverRowPrint
          diver={diver}
          printedAlert={context.printedMedicalAlerts?.texts.get(diver.bookingId)}
          state={state}
          checkpoint={checkpoint}
          auditLabel={rollCallLabelText(t, rollCallLabel(checkpoint, rc))}
          teamLabel={buddyTeamLabel(diver.buddyTeam ? [diver.buddyTeam] : [])}
          locale={locale}
          timezone={timezone}
          t={t}
        />
      </div>
    </li>
  );
}
