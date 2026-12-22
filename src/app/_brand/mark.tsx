import { MARK_CORAL, MARK_FOAM, MARK_GROUND } from "./colors";

/** **The bubble-trail mark, at any size, for the bitmaps a browser asks for.** */

export function BubbleMark({ size, maskable = false }: { size: number; maskable?: boolean }) {
  // **Android's safe zone is the inner 80% of the diameter of a circle inscribed in the icon**, so
  // a maskable icon has to assume everything outside that is cropped away by whatever shape the
  // launcher uses.
  const inset = maskable ? size * 0.2 : 0;
  const artwork = size - inset * 2;
  const unit = artwork / 32;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        background: MARK_GROUND,
        // A maskable icon must bleed to the edge — the launcher supplies the corner.
        borderRadius: maskable ? 0 : unit * 7,
      }}
    >
      {[
        { left: 3, top: 15, diameter: 12, fill: MARK_FOAM, opacity: 1 },
        { left: 13, top: 8, diameter: 8, fill: MARK_FOAM, opacity: 0.85 },
        { left: 21, top: 4, diameter: 5, fill: MARK_CORAL, opacity: 1 },
      ].map((bubble) => (
        <div
          key={`${bubble.left}-${bubble.top}`}
          style={{
            position: "absolute",
            left: inset + bubble.left * unit,
            top: inset + bubble.top * unit,
            width: bubble.diameter * unit,
            height: bubble.diameter * unit,
            borderRadius: 999,
            background: bubble.fill,
            opacity: bubble.opacity,
          }}
        />
      ))}
    </div>
  );
}
