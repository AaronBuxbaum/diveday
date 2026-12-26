import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { scopedId } from "@/lib/trips/element-id";
import { confirmProposedGearUnits } from "../proposal-actions";
import { assignmentCounts } from "./assignment-counts";
import { ConfirmProposals } from "./ProposedUnit";
import type { PrepView } from "./prep-view";

type ProposalPick = { bookingId: string; gearItemId: string };

export function AssignmentsHeading({
  view,
  proposalPicks,
}: {
  view: PrepView;
  proposalPicks: ProposalPick[];
}) {
  const { prep, t, tripId, idPrefix, cancelled, sailed } = view;
  const { assignmentRows, loadOut } = prep;
  const counts = assignmentCounts(assignmentRows, proposalPicks);
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h2
          id={scopedId(idPrefix, "assignments-heading")}
          tabIndex={-1}
          className={`scroll-mt-28 ${SECTION_TITLE_CLASS}`}
        >
          {t("gear.prep.heading")}
        </h2>
        {loadOut ? (
          <p className="mt-1 text-sm text-muted">
            {counts.missing > 0 && !cancelled && !sailed ? (
              <span className="font-medium text-foreground">
                {t("gear.prep.cartDiversWaiting", { divers: counts.diversWaiting })}
              </span>
            ) : (
              t("gear.prep.cartLineAssigned", {
                assigned: counts.assigned,
                needed: counts.needed,
              })
            )}
            {[
              counts.missing > 0 && !cancelled && !sailed && counts.proposed > 0
                ? t("gear.prep.cartProposed", { proposed: counts.proposed })
                : null,
              loadOut.serviceFlagged > 0
                ? t("gear.prep.cartServiceFlagged", { count: loadOut.serviceFlagged })
                : null,
            ]
              .filter((line) => line !== null)
              .map((line) => ` · ${line}`)
              .join("")}
          </p>
        ) : null}
      </div>
      {counts.proposed > 0 ? (
        <ConfirmProposals
          className="min-w-0 max-w-full"
          tripId={tripId}
          picks={proposalPicks}
          confirm={confirmProposedGearUnits}
          count={counts.proposed}
        />
      ) : null}
    </div>
  );
}
