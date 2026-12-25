import { HapticsToggle } from "@/components/HapticsToggle";
import { MilestoneHaptics } from "@/components/MilestoneHaptics";
import { SubSurfaceRipple } from "@/components/SubSurfaceRipple";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck";
import { liveManifestHref, type OfflineTripView } from "@/features/boarding/manifest-deck";

export function OfflineTripFoot({
  view,
  controls,
  tripId,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  tripId: string;
}) {
  const { envelope, checkpoint, totalDivers, boarded, allBoarded } = view;
  const { t } = controls;
  return (
    <>
      {/* Per-device controls in one disclosure, as the live "On this phone" group; hidden when empty. */}
      <section
        className="mt-8 border-t border-border pt-5 has-[[data-phone-prefs]:empty]:hidden"
        aria-labelledby="offline-phone-heading"
      >
        <details id="offline-phone-settings" className="group/offline-phone">
          <summary className="group/summary flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-surface-sunken/70 focus-visible:focus-ring-inset [&::-webkit-details-marker]:hidden">
            <DisclosureCaret className="group-open/offline-phone:rotate-90" />
            <h2
              id="offline-phone-heading"
              className="text-base font-semibold group-hover/summary:underline"
            >
              {t("manifest.onThisPhone")}
            </h2>
          </summary>
          <div data-phone-prefs className="grid gap-3 pt-4 sm:grid-cols-2">
            {/* Renders nothing without a vibration motor, which is every iPhone. */}
            <HapticsToggle
              copy={{ toggleLabel: t("shared.haptics.toggleLabel") }}
              className="h-full w-full justify-start"
            />
          </div>
        </details>
      </section>

      <footer className="mt-8 flex flex-wrap items-center gap-4 border-t border-border pt-5">
        <a
          href={liveManifestHref(envelope, tripId, checkpoint)}
          className={buttonClass({
            size: "boat",
            className: "w-full sm:w-auto",
          })}
        >
          {t("shared.offlineManifest.single.openLiveManifest")}
        </a>
      </footer>

      {/*
        These react only to the envelope's counts, which cannot change on an expired copy, and skip their first
        render. A same-device reaction, never a claim the server confirmed anything.
      */}
      <MilestoneHaptics total={totalDivers} boarded={boarded} />
      {/* Gated on `allBoarded`, not `rollCallComplete`: a carried-forward not-boarded diver makes awaiting 0. */}
      <SubSurfaceRipple
        complete={allBoarded}
        copy={{
          iconTitle: t("shared.subSurfaceRipple.iconTitle"),
          message: t("shared.subSurfaceRipple.message"),
        }}
      />
    </>
  );
}
