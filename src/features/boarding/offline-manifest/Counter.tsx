import { sectionCardClass } from "@/components/ui/card";
import { StatusMark } from "@/components/ui/StatusMark";
import type { OfflineTripControls } from "./controls";
import type { OfflineTripView } from "./trip-view";

/**
 * The desk with no signal (ADR 20260907-the-counter-survives-offline): each seat's arrival tap, working
 * seats first. One flat row shape; a seat that cannot take a tap says why on its status line.
 */
export function OfflineCounter({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { counterSeats, expired } = view;
  const { t, busyArrival, recordArrival } = controls;
  return counterSeats.length > 0 ? (
    <section
      className={sectionCardClass({ padding: "none", className: "mt-6" })}
      aria-labelledby="offline-counter-heading"
    >
      <h2 id="offline-counter-heading" className="px-4 py-4 text-base font-semibold text-ink">
        {t("shared.offlineManifest.single.counter.heading")}
      </h2>
      <ul className="divide-y divide-border border-t border-border">
        {counterSeats.map(({ diver, arrival, refused, settled }) => {
          const arrived = arrival !== undefined;
          const busy = busyArrival === diver.bookingId;
          // Why the row went back, when the server refused this seat's newest tap. `not_bookable` covers both a
          // cancelled seat and one the desk released since the copy was saved, so the sentence says both.
          const refusal = refused ? (
            <p className="px-4 pb-3 ps-12 text-sm font-medium text-danger">
              {t(
                refused.reason === "not_ready"
                  ? "shared.offlineManifest.single.counter.refusedNotReady"
                  : refused.reason === "not_bookable"
                    ? "shared.offlineManifest.single.counter.refusedNotBookable"
                    : refused.reason === "boarded"
                      ? "shared.offlineManifest.single.counter.refusedBoarded"
                      : "shared.offlineManifest.single.counter.refusedGeneric",
              )}
            </p>
          ) : null;
          // No tap on a seat the server would refuse: blocked by readiness (`not_ready`) or released by the desk
          // (`not_bookable`). Only the desk's control goes; the roll call still boards a body the crew can see.
          if (diver.readiness.status !== "ready" || diver.notHere) {
            const blocked = diver.readiness.status !== "ready";
            // Readiness's own reasons, already in the reader's language; then the desk's release.
            const why = [
              // mutation-ok: a ready seat carries no blockers, so the guard only skips an empty list
              ...(blocked ? diver.readiness.blockers.map((blocker) => blocker.text) : []),
              ...(blocked && diver.readiness.blockers.length === 0
                ? [t("shared.offlineManifest.single.blockedBadge")]
                : []),
              ...(diver.notHere
                ? [
                    diver.turnedAway
                      ? t("shared.offlineManifest.single.turnedAwayBadge")
                      : t("shared.offlineManifest.single.notHereBadge"),
                  ]
                : []),
            ].join(" · ");
            return (
              <li key={diver.bookingId}>
                <div className="flex min-h-14 items-start gap-3 px-4 py-3">
                  <span aria-hidden="true" className="size-5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="block text-base font-semibold text-ink">{diver.fullName}</span>
                    <span
                      className={`mt-1 block text-base ${blocked ? "font-semibold text-danger" : "text-muted"}`}
                    >
                      {why}
                    </span>
                  </span>
                </div>
                {refusal}
              </li>
            );
          }
          return (
            <li key={diver.bookingId}>
              <button
                type="button"
                disabled={busy || expired}
                aria-busy={busy}
                aria-pressed={arrived}
                onClick={() => recordArrival(diver.bookingId, arrived ? "cleared" : "arrived")}
                // The flat row (B01). Settled rows dim: the dock copy has no
                // roster groups to file them under.
                // mutation-ok: the dimming is styling only; the row says checked in, in words
                className={`flex min-h-14 w-full touch-manipulation items-start gap-3 px-4 py-3 text-start hover:bg-surface-sunken disabled:opacity-60${settled ? " opacity-70" : ""}`}
              >
                <StatusMark variant={arrived ? "checked" : "unchecked"} size="md" />
                <span className="min-w-0 flex-1 whitespace-normal break-words">
                  <span className="block text-base font-semibold text-ink">{diver.fullName}</span>{" "}
                  {/* The control names which question it answers, so nobody boards a diver from the wrong list. */}
                  {/* `text-base`: a wet-thumb surface in sun. */}
                  <span className="mt-1 block text-base">
                    {/* A tap not sent yet carries roll call's "waiting to send"; the banner already says the copy is saved. */}
                    {!arrived
                      ? t("shared.offlineManifest.single.counter.notCheckedInLabel")
                      : `${t("shared.presence.arrived")}${
                          arrival.local && arrival.pending
                            ? ` ${t("shared.offlineManifest.single.statePendingSuffix")}`
                            : ""
                        }`}
                  </span>
                </span>
              </button>
              {refusal}
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
}
