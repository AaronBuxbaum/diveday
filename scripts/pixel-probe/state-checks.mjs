import {
  CHECKS,
  CORNER_NEAR,
  DEFAULT_RING_REACH,
  GLOBAL_RING,
  GLOBAL_RING_INSET,
} from "./catalogue.mjs";
import { bottom, rectsDiffer, right, round1 } from "./geometry.mjs";
import { guide } from "./page-index.mjs";
import { CORNERS } from "./ring-checks.mjs";

/** @typedef {{ corner: string, expected: number, actual: number, gap: number, miss: number }} CornerMiss */

function outlineVisible(outline) {
  return Boolean(outline && outline.style !== "none" && outline.width > 0 && outline.alpha > 0.02);
}

/** How far a focus state's ring reaches outside the box: outline or ring shadow. */
export function ringReach(state) {
  if (!state) return DEFAULT_RING_REACH;
  let reach = 0;
  if (outlineVisible(state.outline)) reach = state.outline.offset + state.outline.width;
  if (state.shadow && state.shadow !== "none") {
    for (const part of state.shadow.split(/,(?![^(]*\))/)) {
      if (/\binset\b/.test(part)) continue;
      const lengths = (
        part
          .replace(/rgba?\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|#\w+/g, "")
          .match(/-?[\d.]+px/g) || []
      ).map((token) => Number.parseFloat(token));
      const [dx = 0, dy = 0, blur = 0, spread = 0] = lengths;
      const colour = part.match(/rgba?\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)/);
      const transparent = colour && /,\s*0\)$|\/\s*0\)$/.test(colour[0]);
      if (transparent) continue;
      reach = Math.max(reach, spread + Math.max(Math.abs(dx), Math.abs(dy)) + blur);
    }
  }
  return round1(reach);
}

function paintKey(box) {
  return `${box.bg}|${box.bgi}|${box.bc}|${box.shadow}`;
}

/**
 * The flags one element's hover and focus states earn, given the rest state
 * they are compared to. Called inside the state pass so a flagged state can be
 * photographed while it is still forced.
 */
export function analyzeStates(element, rest, hover, focus) {
  const flags = [];
  const make = (check, fields) => ({
    check,
    severity: fields.severity || CHECKS[check].severity,
    el: element.i,
    sig: element.sig,
    csig: element.csig,
    cls: element.cls,
    label: element.label,
    rect: rest.rect,
    state: fields.state,
    msg: fields.msg,
    measure: fields.measure || {},
    guides: fields.guides || [],
  });
  for (const [state, snap] of [
    ["hover", hover],
    ["focus", focus],
  ]) {
    if (!snap) continue;
    if (state === "hover" && !snap.matches.hover) continue;
    if (state === "focus" && !snap.matches.focusVisible) continue;
    const sizeMoved = Math.abs(snap.ow - rest.ow) > 0.5 || Math.abs(snap.oh - rest.oh) > 0.5;
    const parentMoved = rectsDiffer(rest.parentRect, snap.parentRect);
    const siblingsMoved = rest.sib.some((rect, index) => rectsDiffer(rect, snap.sib[index]));
    if (sizeMoved || parentMoved || siblingsMoved) {
      flags.push(
        make(state === "hover" ? "hover-shift" : "focus-shift", {
          state,
          msg: `${state} ${sizeMoved ? `resizes it ${rest.ow}×${rest.oh} → ${snap.ow}×${snap.oh}` : parentMoved ? "moves its parent" : "moves its siblings"}`,
          measure: {
            before: [rest.ow, rest.oh],
            after: [snap.ow, snap.oh],
            parentMoved,
            siblingsMoved,
          },
          guides: [guide(rest.rect, "cyan"), guide(snap.rect, "magenta")],
        }),
      );
    }
  }
  if (focus?.matches.focusVisible) {
    const ringShown = outlineVisible(focus.outline);
    const shadowChanged = focus.shadow !== rest.shadow;
    const selfRest = rest.rel.find((box) => box.k === "self");
    const selfFocus = focus.rel.find((box) => box.k === "self");
    const paintChanged = selfRest && selfFocus && paintKey(selfRest) !== paintKey(selfFocus);
    const inkChanged = focus.color !== rest.color || focus.deco !== rest.deco;
    if (!ringShown && !shadowChanged && !paintChanged && !inkChanged) {
      flags.push(
        make("focus-invisible", {
          state: "focus",
          msg: "keyboard focus changes nothing visible (no outline, ring, fill or ink change)",
          measure: { outline: focus.outline },
          guides: [guide(rest.rect, "magenta")],
        }),
      );
    } else {
      const reach = ringReach(focus);
      const global =
        ringShown &&
        [GLOBAL_RING, GLOBAL_RING_INSET].some(
          (sanctioned) =>
            Math.abs(focus.outline.width - sanctioned.width) < 0.5 &&
            Math.abs(focus.outline.offset - sanctioned.offset) < 0.5,
        );
      if (!global) {
        flags.push(
          make("focus-ring-differs", {
            state: "focus",
            msg: ringShown
              ? `focus ring is ${focus.outline.width}px at ${focus.outline.offset}px offset, not the global 3px at 2px (or -3px inset)`
              : shadowChanged
                ? `focus is a box-shadow ring (${reach}px reach), not the global outline`
                : "focus is shown only by a fill, border or ink change — no ring",
            measure: { outline: focus.outline, shadow: focus.shadow, reach },
            guides: [guide(rest.rect, "magenta")],
          }),
        );
      }
    }
  }
  if (hover?.matches.hover) {
    for (const box of hover.rel) {
      const before = rest.rel.find((candidate) => candidate.k === box.k);
      if (!before) continue;
      const filled = box.bg !== before.bg || box.bgi !== before.bgi;
      if (!filled || box.bgAlpha <= 0.02) continue;
      const container = box.container;
      if (container) {
        const inner = {
          x: container.rect[0] + container.bw[3],
          y: container.rect[1] + container.bw[0],
          w: container.rect[2] - container.bw[1] - container.bw[3],
          h: container.rect[3] - container.bw[0] - container.bw[2],
        };
        const fill = { x: box.rect[0], y: box.rect[1], w: box.rect[2], h: box.rect[3] };
        /** @type {CornerMiss | null} */
        let worst = null;
        for (const [k, corner] of CORNERS.entries()) {
          const outerRadius = Math.max(
            0,
            container.rad[k] - Math.max(container.bw[0], container.bw[3]),
          );
          if (outerRadius <= 0.5) continue;
          const dx =
            corner === "tl" || corner === "bl" ? fill.x - inner.x : right(inner) - right(fill);
          const dy =
            corner === "tl" || corner === "tr" ? fill.y - inner.y : bottom(inner) - bottom(fill);
          if (dx < -0.5 || dy < -0.5 || dx > CORNER_NEAR || dy > CORNER_NEAR) continue;
          const gap = (dx + dy) / 2;
          if (container.clips && gap < 0.75) continue;
          const expected = Math.max(0, outerRadius - gap);
          const miss = Math.abs(box.rad[k] - expected);
          if (miss > 2 && (!worst || miss > worst.miss)) {
            worst = {
              corner,
              expected: round1(expected),
              actual: box.rad[k],
              gap: round1(gap),
              miss,
            };
          }
        }
        if (worst) {
          flags.push(
            make("fill-corners", {
              state: "hover",
              msg: `hover fill's ${worst.corner} corner is ${worst.actual}px, ${worst.gap}px inside a ${container.rad[CORNERS.indexOf(worst.corner)]}px container corner (nests at ≈${worst.expected}px)${container.clips ? "" : " and the container does not clip"}`,
              measure: { ...worst, fill: box.k, containerClips: container.clips },
              guides: [guide(fill, "magenta"), guide(container.rect, "orange")],
            }),
          );
        }
      }
      if (box.text) {
        const fill = { x: box.rect[0], y: box.rect[1], w: box.rect[2], h: box.rect[3] };
        const [tx, ty, tw, th] = box.text;
        const room = {
          left: tx - fill.x,
          right: right(fill) - (tx + tw),
          top: ty - fill.y,
          bottom: bottom(fill) - (ty + th),
        };
        const tight = Object.entries(room).filter(([, value]) => value < 4 && value > -20);
        if (tight.length > 0) {
          flags.push(
            make("fill-tight", {
              state: "hover",
              msg: `hover fill leaves ${tight.map(([side, value]) => `${round1(value)}px ${side}`).join(", ")} around its text`,
              measure: Object.fromEntries(
                Object.entries(room).map(([side, value]) => [side, round1(value)]),
              ),
              guides: [guide(fill, "magenta"), guide(box.text, "cyan")],
            }),
          );
        }
      }
      break;
    }
  }
  return flags;
}
