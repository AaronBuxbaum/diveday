// Uneven gaps, and content that leaves its box.

import { isVerticalStack } from "./edge-checks.mjs";
import {
  bottom,
  contentBox,
  left,
  overlapY,
  paddingBox,
  rectOf,
  right,
  round1,
  top,
  union,
} from "./geometry.mjs";
import { flowKids, guide, isPainted, isVisible, makeFlag } from "./page-index.mjs";

/**
 * Whether a flex line spreads its free space between its items
 * (`justify-content: space-between`, `-around`, `-evenly`) along the axis the
 * gap is read on, and has some left over. There an empty item's gap comes out
 * of that free space: the items at the ends stay at the ends, and nothing
 * visible moves (the ready roster row's empty badge slot, the Pager's
 * placeholder). A line with no free space has its gap pushing something.
 */
function spreadWithRoom(el, all, vertical) {
  if (!/flex/.test(el.disp) || !/space-(between|around|evenly)/.test(el.jc)) return false;
  if (/reverse/.test(el.fd) || /column/.test(el.fd) !== vertical) return false;
  const box = contentBox(el);
  const size = vertical ? box.h : box.w;
  const used = all.reduce((sum, kid) => sum + (vertical ? kid.h : kid.w), 0);
  const gap = vertical ? el.gapR : el.gapC;
  return size - used - gap * (all.length - 1) > 0.5;
}

export function checkGaps(ix, enabled) {
  const flags = [];
  for (const el of ix.els) {
    if (!isVisible(el)) continue;
    const all = flowKids(ix, el, { keepTiny: true });
    const kids = all.filter((kid) => isVisible(kid));
    if (kids.length === 0 || all.length < 2) continue;
    // One visible item has no stacking to read, so its container's own
    // direction says which way the gap runs.
    const vertical =
      kids.length < 2 ? !/flex/.test(el.disp) || /column/.test(el.fd) : isVerticalStack(kids);
    const horizontal =
      !vertical &&
      kids.every(
        (kid, index) =>
          index === 0 ||
          (left(kid) >= right(kids[index - 1]) - 0.5 && overlapY(kid, kids[index - 1]) > 0),
      );
    if (!vertical && !horizontal) continue;
    const gapOf = (a, b) => (vertical ? top(b) - bottom(a) : left(b) - right(a));
    if (enabled.has("uneven-gaps") && kids.length >= 3 && !/space-(around|evenly)/.test(el.jc)) {
      let run = [kids[0]];
      const runs = [];
      for (let index = 1; index < kids.length; index += 1) {
        if (ix.sigOf(kids[index]) === ix.sigOf(run[0])) run.push(kids[index]);
        else {
          runs.push(run);
          run = [kids[index]];
        }
      }
      runs.push(run);
      for (const same of runs) {
        if (same.length < 3) continue;
        const gaps = [];
        for (let index = 1; index < same.length; index += 1)
          gaps.push(gapOf(same[index - 1], same[index]));
        const spread = Math.max(...gaps) - Math.min(...gaps);
        if (spread <= 2) continue;
        const at = gaps.indexOf(Math.max(...gaps));
        flags.push(
          makeFlag(ix, "uneven-gaps", same[at + 1], {
            msg: `${same.length} like siblings with gaps ${gaps.map(round1).join("/")}px`,
            measure: { gaps: gaps.map(round1), axis: vertical ? "y" : "x" },
            guides: same.map((kid) => guide(kid, "magenta")),
          }),
        );
        flags[flags.length - 1].csig = ix.sigOf(el);
      }
    }
    if (enabled.has("phantom-gap")) {
      // A zero-size in-flow item at either end of a gapped flex or grid track
      // still takes its gap, pushing the real content off centre — the
      // settings rows whose label sat 2px high over an empty description.
      const gap = vertical ? el.gapR : el.gapC;
      const gapped = /flex|grid/.test(el.disp) && gap > 0 && kids.length >= 1;
      const spread = spreadWithRoom(el, all, vertical);
      if (gapped && !spread) {
        for (const [position, hollow] of [
          ["first", all[0]],
          ["last", all.at(-1)],
        ]) {
          if (!hollow || isVisible(hollow) || hollow.vis === "hidden") continue;
          if (vertical ? hollow.h > 1 : hollow.w > 1) continue;
          if (all.length < 2) continue;
          flags.push(
            makeFlag(ix, "phantom-gap", hollow, {
              msg: `an empty ${hollow.tag} is the ${position} item of a ${round1(gap)}px-gap ${
                vertical ? "column" : "row"
              }, adding a gap nothing fills`,
              measure: { gap: round1(gap), position },
              guides: [
                guide(el, "orange"),
                ...kids.slice(0, 3).map((kid) => guide(kid, "magenta")),
              ],
              rect: rectOf(el),
            }),
          );
          flags[flags.length - 1].csig = ix.sigOf(el);
        }
      }
      for (let index = 1; index < all.length - 1; index += 1) {
        const hollow = all[index];
        if (isVisible(hollow) || hollow.vis === "hidden" || hollow.op <= 0.01) continue;
        if (vertical ? hollow.h > 1 : hollow.w > 1) continue;
        const before = all.slice(0, index).reverse().find(isVisible);
        const after = all.slice(index + 1).find(isVisible);
        if (!before || !after) continue;
        const spanned = gapOf(before, after);
        const others = [];
        for (let k = 1; k < kids.length; k += 1) {
          if (kids[k - 1] === before && kids[k] === after) continue;
          others.push(gapOf(kids[k - 1], kids[k]));
        }
        // Spread items sit their gap plus a share of the free space apart, so
        // only their measured spacing says what doubled looks like; with no
        // other pair to measure, the two sit at the line's ends either way.
        if (spread && others.length === 0) continue;
        const usual =
          others.length > 0
            ? others.sort((a, b) => a - b)[Math.floor(others.length / 2)]
            : vertical
              ? el.gapR
              : el.gapC;
        if (!(usual > 0) || spanned < usual * 1.5 || spanned - usual < 4) continue;
        flags.push(
          makeFlag(ix, "phantom-gap", hollow, {
            msg: `an empty ${hollow.tag} leaves ${round1(spanned)}px where siblings sit ${round1(usual)}px apart`,
            measure: { spanned: round1(spanned), usual: round1(usual) },
            guides: [guide(before, "magenta"), guide(after, "magenta"), guide(el, "orange")],
            rect: rectOf(hollow),
          }),
        );
        flags[flags.length - 1].csig = ix.sigOf(el);
      }
    }
  }
  return flags;
}

export function checkOverflow(ix, enabled) {
  const flags = [];
  const { doc } = ix.snapshot;
  if (enabled.has("page-overflow") && doc && doc.scrollWidth > doc.width + 0.5) {
    const docWidth = doc.width;
    const culprits = ix.els.filter((el) => {
      if (!isVisible(el) || el.pos === "fixed") return false;
      if (right(el) <= docWidth + 0.5 && left(el) >= -0.5) return false;
      let clipper = ix.els[el.cp];
      while (clipper) {
        if (clipper.clipsX && right(clipper) <= docWidth + 0.5 && left(clipper) >= -0.5)
          return false;
        clipper = ix.els[clipper.cp];
      }
      return true;
    });
    const outermost = culprits.filter((el) => !culprits.some((other) => other.i === el.p));
    const shown = outermost.length > 0 ? outermost : [null];
    for (const el of shown.slice(0, 5)) {
      flags.push(
        makeFlag(ix, "page-overflow", el, {
          msg: `the page is ${round1(doc.scrollWidth - docWidth)}px wider than the viewport${
            el ? ` — <${el.tag}> reaches x = ${round1(right(el))}` : ""
          }`,
          measure: { scrollWidth: doc.scrollWidth, width: docWidth, culprits: culprits.length },
          guides: el ? [guide(el, "magenta"), guide([docWidth, el.y, 0.01, el.h], "orange")] : [],
          rect: el ? undefined : [0, 0, docWidth, 10],
        }),
      );
    }
  }
  for (const el of ix.els) {
    if (!isVisible(el)) continue;
    const lines = el.text || [];
    if (enabled.has("text-spill") && lines.length > 0 && el.disp !== "inline" && !el.clips) {
      const ink = union(lines);
      const spillX = Math.max(right(ink) - right(el), el.x - ink.x);
      // A Range rect is the font's content area, which is *meant* to overhang
      // a line box set tighter than it (`leading-none`, `leading-[1.1]`) by
      // half the difference on each side. Only spill past that is spill.
      const overhang = Math.max(0, (Math.max(...lines.map((line) => line[3])) - el.lh) / 2);
      const spillY = Math.max(bottom(ink) - bottom(el), el.y - ink.y) - overhang;
      if ((spillX > 1 || spillY > 1) && el.to !== "ellipsis" && !(el.lc > 0)) {
        flags.push(
          makeFlag(ix, "text-spill", el, {
            severity: isPainted(el) ? "S1" : "S2",
            msg: `text runs ${round1(Math.max(spillX, spillY))}px outside its ${
              isPainted(el) ? "painted " : ""
            }box`,
            measure: { spillX: round1(spillX), spillY: round1(spillY) },
            guides: [guide(el, "magenta"), guide(ink, "cyan")],
          }),
        );
      }
    }
    const truncates = el.to === "ellipsis" || el.lc > 0;
    if (enabled.has("truncated") && truncates && (el.sw > el.cw + 0.5 || el.sh > el.ch + 0.5)) {
      flags.push(
        makeFlag(ix, "truncated", el, {
          msg: `text truncated (${el.lc > 0 ? `${el.lc}-line clamp` : "ellipsis"}): "${el.label}"`,
          measure: { scrollWidth: el.sw, clientWidth: el.cw },
          guides: [guide(el, "magenta")],
        }),
      );
    }
    if (enabled.has("hard-clip") && el.clips && !truncates) {
      const hidesX = el.clipsX && !/auto|scroll/.test(el.ovx) && el.sw > el.cw + 1;
      const hidesY = el.clipsY && !/auto|scroll/.test(el.ovy) && el.sh > el.ch + 1;
      if (!hidesX && !hidesY) continue;
      const clip = paddingBox(el);
      const cut = [];
      const past = (lineBox) =>
        (hidesX && (right(lineBox) > right(clip) + 1 || lineBox.x < clip.x - 1)) ||
        (hidesY && (bottom(lineBox) > bottom(clip) + 1 || lineBox.y < clip.y - 1));
      // Its own text first: a clipping box that holds its words directly
      // (no child element) hides them just the same.
      for (const line of el.text || []) {
        const lineBox = { x: line[0], y: line[1], w: line[2], h: line[3] };
        if (past(lineBox)) {
          cut.push({ kid: el, line: lineBox });
          break;
        }
      }
      const walk = (node, depth) => {
        if (depth > 8 || cut.length > 3) return;
        for (const kidIndex of ix.kids[node.i]) {
          const kid = ix.els[kidIndex];
          if (!isVisible(kid) || kid.srOnly) continue;
          for (const line of kid.text || []) {
            const lineBox = { x: line[0], y: line[1], w: line[2], h: line[3] };
            if (past(lineBox)) {
              cut.push({ kid, line: lineBox });
              break;
            }
          }
          if (kid.cp === el.i || kid.cp === node.cp) walk(kid, depth + 1);
        }
      };
      walk(el, 0);
      if (cut.length === 0) continue;
      flags.push(
        makeFlag(ix, "hard-clip", el, {
          msg: `clips ${cut.length > 3 ? "several lines" : `"${cut[0].kid.label}"`} (${
            hidesX ? `${el.sw - el.cw}px wide` : ""
          }${hidesX && hidesY ? ", " : ""}${hidesY ? `${el.sh - el.ch}px tall` : ""} hidden)`,
          measure: {
            scroll: [el.sw, el.sh],
            client: [el.cw, el.ch],
            cut: cut.map((entry) => ix.sigOf(entry.kid)),
          },
          guides: [guide(el, "orange"), ...cut.map((entry) => guide(entry.line, "magenta"))],
        }),
      );
    }
  }
  return flags;
}
