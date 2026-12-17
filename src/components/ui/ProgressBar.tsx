export interface ProgressSegment {
  /** Clamped, so a bad count cannot overflow the bar. */
  fraction: number;
  className: string;
  key: string;
}

/**
 * The app's one progress bar. Every fill is a full-width sheet scaled with `scaleX`, never a
 * `width` (principle 5: transform only), stacked widest first at its cumulative share. It renders
 * no ARIA of its own: the caller owns what the bar means.
 */
export function ProgressBar({
  segments,
  className = "",
  trackClassName = "bg-surface-sunken",
  ...rest
}: {
  /** Left to right, as a reader sees them. */
  segments: ProgressSegment[];
  className?: string;
  trackClassName?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  // Rounded so `2/6 + 3/6 + 1/6` writes a stable number for the visual baselines.
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 1e4) / 1e4;
  let running = 0;
  const layers = segments.map((segment) => {
    running = clamp(running + segment.fraction);
    return { ...segment, cumulative: running };
  });
  return (
    <div
      {...rest}
      className={`relative overflow-hidden rounded-full ${trackClassName} ${className}`.trim()}
    >
      {/* Reversed: the widest sheet is furthest back. */}
      {[...layers]
        .reverse()
        .map((layer) =>
          layer.cumulative <= 0 ? null : (
            <div
              key={layer.key}
              style={{ transform: `scaleX(${layer.cumulative})` }}
              className={`absolute inset-0 origin-left transition-transform ${layer.className}`}
            />
          ),
        )}
    </div>
  );
}

/**
 * Readiness as one bar: ready, then blocked, then the bare track. `of` is the caller's (capacity, or
 * everyone expected); decorative, since every count is in the words beside it.
 */
export function ReadinessBar({
  ready,
  blocked,
  of,
  className = "",
}: {
  ready: number;
  blocked: number;
  /** A track of 0 draws empty. */
  of: number;
  className?: string;
}) {
  const share = (count: number) => (of > 0 ? count / of : 0);
  return (
    <ProgressBar
      aria-hidden="true"
      data-readiness-bar=""
      className={`h-2 ${className}`.trim()}
      segments={[
        { key: "ready", fraction: share(ready), className: "bg-success" },
        { key: "blocked", fraction: share(blocked), className: "bg-danger" },
      ]}
    />
  );
}
