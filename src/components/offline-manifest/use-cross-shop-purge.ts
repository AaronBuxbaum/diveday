import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useEffect,
  useRef,
} from "react";
import {
  listOfflineManifests,
  loadOfflineManifest,
  purgeOfflineManifestsExceptShop,
} from "@/lib/boarding/offline-manifest-store";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import type { SavedCopyAction } from "./saved-copy";

/**
 * SEC-D3 (review 20260802). The cross-shop purge used to run only from
 * `OfflineManifestAutoSave`, which mounts in the *staff shop layout*. A
 * captain who lives on this shell — bookmarks it, opens it at the dock, never
 * navigates into `/shop/**` on that device — therefore never ran one, so a
 * shared or reassigned boat tablet kept the previous shop's roster
 * decryptable indefinitely.
 *
 * Deliberately its **own** effect rather than a step inside the list branch
 * below: the URL a captain actually bookmarks is the one the list links to,
 * `?trip=<id>`, and the one `manifest-sw.js` replays after a failed reload —
 * so a purge that ran only on the list branch would miss exactly the person
 * SEC-D3 is about (security review, 2026-08-06). Runs on both branches, and
 * again on every reconnect.
 *
 * It never blocks a render. The purge needs a server round trip to learn
 * which tenant this browser is signed in as, and on a marina connection that
 * can take as long as `fetchCurrentShopSlug`'s timeout allows — a captain
 * opening the roll call must never wait on it, which is the entire premise of
 * this surface. Before identity is verified, the offline-reference decision
 * permits saved copies to render. Once it is verified, `OfflineManifestView`
 * filters foreign rows and selected trips immediately; this hook then removes
 * resolved foreign copies while retaining pending evidence for its own shop.
 */
export function useCrossShopPurge({
  tripId,
  tenantSlugRef,
  getTenantRound,
  resolveTenant,
  dispatchSaved,
  setList,
  onListPurged,
  onTenantVerified,
  onTripPurged,
  refreshDiscarded,
  tenantChangeRevision = 0,
}: {
  tripId: string;
  tenantSlugRef: MutableRefObject<string | null>;
  getTenantRound: () => number | null;
  resolveTenant: () => Promise<string | null>;
  dispatchSaved: Dispatch<SavedCopyAction>;
  setList: Dispatch<SetStateAction<OfflineManifestEnvelope[] | null>>;
  onListPurged: (saved: OfflineManifestEnvelope[], currentShopSlug: string) => void;
  onTenantVerified: (currentShopSlug: string) => void;
  onTripPurged: () => void;
  refreshDiscarded: () => void;
  /** Rerun authenticated tenant verification after a sync explicitly detects a switch. */
  tenantChangeRevision?: number;
}) {
  const latestTenantChangeRevision = useRef(tenantChangeRevision);
  const latestPurgeRound = useRef(0);
  latestTenantChangeRevision.current = tenantChangeRevision;
  useEffect(() => {
    let cancelled = false;
    const verificationRevision = tenantChangeRevision;
    const purge = async () => {
      // A reconnect can start a newer verification while this pass is waiting
      // on a trip lock. Supersede this pass before resolving the new tenant;
      // the store checks this predicate immediately before every deletion.
      const purgeRound = ++latestPurgeRound.current;
      const isCurrentRound = () =>
        !cancelled &&
        purgeRound === latestPurgeRound.current &&
        verificationRevision === latestTenantChangeRevision.current;
      // Re-verified each round rather than read from the cache: a reconnect is
      // exactly when the signed-in shop may have changed, which is the event
      // this whole mechanism exists for.
      tenantSlugRef.current = null;
      const slug = await resolveTenant();
      if (!isCurrentRound() || !slug) return;
      const tenantRound = getTenantRound();
      if (!tenantRound) return;
      onTenantVerified(slug);
      let purgedTripIds: string[];
      try {
        purgedTripIds = await purgeOfflineManifestsExceptShop(slug, tenantRound, {
          isCurrent: isCurrentRound,
        });
      } catch {
        // Best-effort, unlike the auto-save path, which fails its whole round
        // when the purge throws. There the alternative is writing a second
        // shop's rosters in beside the first; here the alternative is blanking
        // the list a captain is standing on the dock reading. Residency is
        // shortened when this succeeds and unchanged when it does not.
        return;
      }
      if (!isCurrentRound()) return;
      // Re-read so a record the purge removed stops being displayed in this
      // round rather than at the next visit.
      //
      // **Both branches repaint, and the trip branch says why** (security
      // review, 2026-08-06, F5). This used to re-read only the list — the
      // `current === null ? current : saved` guard below is what confined it to
      // that branch — so on `?trip=<id>` the component kept rendering the
      // in-memory envelope of a record that no longer existed, and every Board
      // / Not-boarded button then raised `OfflineManifestError("unavailable")`:
      // a roster that looks fine at the dock, with dead buttons and a refusal
      // that explains nothing.
      //
      // The asymmetry was deliberate once — blanking the screen a captain is
      // actively reading is its own harm, which is why only the list, where a
      // vanished row costs a link rather than the working surface, repainted.
      // It does not survive what the record actually is. The cross-shop purge
      // can only delete a record belonging to a *different* shop than the
      // session this tablet now holds, so what stays on screen is another
      // shop's diver names, emergency contacts and readiness/medical blockers,
      // rendered with no session behind them — the exact exposure the purge
      // exists to end. And nothing on it can be acted on any more: a roster
      // that cannot record is worse than no roster, because it reads as a head
      // count being kept. Keeping it up would trade an ongoing disclosure for a
      // convenience the buttons can no longer deliver.
      //
      // So it repaints — but never to a bare "nothing saved on this phone",
      // which is the one thing the captain already knows is wrong. The empty
      // state names the cause: a different shop is signed in on this tablet.
      // A failed read leaves the encrypted record intact. A foreign record
      // that survives because it still holds pending evidence also stays in
      // IndexedDB; the view hides it while this different tenant is verified,
      // and it becomes visible again when its own shop signs in. Neither case
      // lets a foreign roster remain visible under the wrong verified tenant.
      //
      // All this round reports is what it found: gone, under this tenant. It
      // deliberately does not decide whether anything was *lost*, or what to
      // say about it — that needs the record this view is showing, and an
      // async callback cannot see React state. It used to bridge that with a
      // ref mirroring `envelope`, which lags its own commit and made the
      // repaint droppable in two different orderings; `savedCopyReducer` now
      // joins the two halves in whichever order they arrive. Read its doc
      // before changing this line.
      if (tripId) {
        const held = await loadOfflineManifest(tripId).catch(() => undefined);
        if (isCurrentRound() && held === null) {
          dispatchSaved({
            type: "gone",
            tenant: slug,
            ...(purgedTripIds.includes(tripId) ? { removedForOtherShop: true as const } : {}),
          });
          onTripPurged();
        }
      } else {
        await listOfflineManifests()
          .then((saved) => {
            if (isCurrentRound()) {
              setList((current) => (current === null ? current : saved));
              onListPurged(saved, slug);
            }
          })
          // A failed refresh keeps the list we already rendered — stale beats
          // blank on a dock tablet; the next purge round retries anyway.
          .catch(() => {});
      }
      // A purge round is also when the store is most likely to have hit the
      // retention ceiling and thrown unsynced roll call away, so ask what was
      // lost right after it rather than only at mount.
      if (isCurrentRound()) refreshDiscarded();
    };
    void purge();
    window.addEventListener("online", purge);
    return () => {
      cancelled = true;
      window.removeEventListener("online", purge);
    };
    // No `t` any more: this round reports a fact and picks no words, so a
    // translator identity can no longer cancel a repaint mid-flight by
    // re-running the effect underneath it.
  }, [
    refreshDiscarded,
    resolveTenant,
    getTenantRound,
    tripId,
    tenantSlugRef,
    dispatchSaved,
    setList,
    onListPurged,
    onTenantVerified,
    onTripPurged,
    tenantChangeRevision,
  ]);
}
