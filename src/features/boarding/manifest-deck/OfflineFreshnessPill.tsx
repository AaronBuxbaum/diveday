import type { OfflineManifestFreshness } from "@/lib/boarding/offline-manifests";

// `-strong` on the two hues whose raw tokens fall under AA on their own 10% fill (docs/design/forms-and-controls.md).
const freshnessToneClass: Record<OfflineManifestFreshness, string> = {
  current: "border-success/30 bg-success-tint text-success-strong",
  aging: "border-warning/40 bg-warning-tint text-warning-strong",
  stale: "border-danger/30 bg-danger-tint text-danger",
};

/** The same hues as ink alone, for the line under the pill, so it reads as the same object. */
export const freshnessInkClass: Record<OfflineManifestFreshness, string> = {
  current: "text-success-strong",
  aging: "text-warning-strong",
  stale: "text-danger",
};

/** The "how old is this saved copy" pill, wherever an offline manifest surfaces. */
export function OfflineFreshnessPill({
  freshness,
  className = "",
  children,
}: {
  freshness: OfflineManifestFreshness;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex min-h-9 items-center rounded-full border px-3 py-1.5 text-sm font-bold ${
        freshnessToneClass[freshness]
      }${className ? ` ${className}` : ""}`}
    >
      {children}
    </span>
  );
}
