import type { requireShopSurface } from "@/features/accounts/session";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { DeckCountNote } from "./DeckCount";
import type { deckCountView } from "./deck-count-view";
import type { ReadyManifestView } from "./manifest-view";
import { PreDepartureCheckList } from "./PreDepartureCheckList";
import { RosterFreshness } from "./RosterFreshness";

/** Under the Deck's progress line: whether this roster is still the shop's, and the dock's checks. */
export function DeckStatus({
  view,
  surface: { shop, session },
  renderId,
  rosterRead,
  deckCount,
  locale,
  t,
}: {
  view: ReadyManifestView;
  surface: Pick<Awaited<ReturnType<typeof requireShopSurface>>, "shop" | "session">;
  renderId: string;
  rosterRead?: string;
  deckCount: ReturnType<typeof deckCountView>;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <>
      <RosterFreshness
        tripId={view.actionContext.tripId}
        locale={locale}
        shop={shop}
        sessionId={session.user.sessionId}
        read={view}
        checkpoint={view.checkpoint}
        renderId={renderId}
        rosterRead={rosterRead}
        t={t}
        compact
      />
      <DeckCountNote comparison={deckCount.comparison} t={t} />
      {view.isDeparture ? (
        <div className="mt-4">
          <PreDepartureCheckList {...view.checklistProps} />
        </div>
      ) : null}
    </>
  );
}
