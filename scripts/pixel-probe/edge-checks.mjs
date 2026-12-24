// Left edges down a stack, and columns down repeated rows.
import { bottom, contentBox, overlapX, right, round1, top } from "./geometry.mjs";
import {
  boxLeft,
  flowKids,
  guide,
  isPainted,
  isVisible,
  makeFlag,
  visualLeft,
} from "./page-index.mjs";

export function isVerticalStack(kids) {
  for (let index = 1; index < kids.length; index += 1) {
    if (top(kids[index]) < bottom(kids[index - 1]) - 1) return false;
    if (overlapX(kids[index], kids[index - 1]) <= 0) return false;
  }
  return true;
}

export function checkRaggedEdges(ix) {
  const flags = [];
  const cache = new Map();
  for (const el of ix.els) {
    if (!isVisible(el) || el.ta === "center") continue;
    if (/flex/.test(el.disp) && /column/.test(el.fd) && /center|end/.test(el.ai)) continue;
    if (/flex/.test(el.disp) && !/column/.test(el.fd)) continue;
    const kids = flowKids(ix, el).filter((kid) => kid.h > 1);
    if (kids.length < 3 || !isVerticalStack(kids)) continue;
    // Each sibling offers two edges a person might align it by: where its
    // content starts, and where its painted box starts (a card, a chip). It
    // lines up if either edge meets the stack's common edge.
    // Only a full-bleed band has no edge to align; a full-width card does.
    const span = ix.snapshot.doc?.width || Number.POSITIVE_INFINITY;
    // Centred text starts wherever centring put it, so it offers no content
    // edge (EntryShell's `text-center` footer at 36 against a column at 24);
    // a centred card still offers its painted box.
    const lefts = kids.map((kid) =>
      /center/.test(kid.ta) ? null : round1(visualLeft(ix, kid, cache)),
    );
    const boxes = kids.map((kid) => {
      const edge = boxLeft(ix, kid, span);
      return edge === null ? null : round1(edge);
    });
    const counts = new Map();
    kids.forEach((_, index) => {
      for (const value of new Set([lefts[index], boxes[index]].filter((v) => v !== null))) {
        counts.set(value, (counts.get(value) || 0) + 1);
      }
    });
    if (counts.size === 0) continue;
    const mode = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    const near = (value) => value !== null && Math.abs(value - mode) < 0.75;
    const strays = kids
      .map((kid, index) => {
        const edge = lefts[index] ?? boxes[index];
        return { kid, left: edge, box: boxes[index], off: edge === null ? null : edge - mode };
      })
      .filter(({ left, box }) => left !== null && !near(left) && !near(box))
      .filter(({ off }) => Math.abs(off) >= 1 && Math.abs(off) <= 12);
    if (strays.length === 0) continue;
    // A stray that is the stack's majority is the stack's choice, not a stray.
    if (strays.length > kids.length / 2) continue;
    const worst = strays.reduce((a, b) => (Math.abs(a.off) > Math.abs(b.off) ? a : b));
    flags.push(
      makeFlag(ix, "ragged-edges", worst.kid, {
        msg: `left edge at ${worst.left}px where ${counts.get(mode)} siblings start at ${mode}px (${round1(worst.off)}px off)`,
        measure: {
          lefts,
          mode,
          strays: strays.map(({ kid, off }) => ({ sig: ix.sigOf(kid), off: round1(off) })),
        },
        guides: [
          ...strays.map(({ kid }) => guide(kid, "magenta")),
          guide([mode, el.y, 0.01, el.h], "green"),
        ],
      }),
    );
    flags[flags.length - 1].csig = ix.sigOf(el);
  }
  // Headings in one column that almost share an edge: the #624 shape, a group
  // title inside some cards and outside others.
  const headings = ix.els.filter((el) => el.heading && isVisible(el) && (el.text || []).length > 0);
  const byColumn = [];
  for (const heading of headings) {
    const start = heading.text[0][0];
    // Same kind only: a page's h1 and a card's h3 are different typographic
    // jobs; the #624 shape is one kind of title in and out of cards.
    const column = byColumn.find((group) =>
      group.some(
        (other) =>
          other.el.tag === heading.tag &&
          other.el.fs === heading.fs &&
          overlapX(other.el, heading) > 0,
      ),
    );
    const entry = { el: heading, start: round1(start) };
    if (column) column.push(entry);
    else byColumn.push([entry]);
  }
  for (const column of byColumn) {
    if (column.length < 3) continue;
    const starts = [...new Set(column.map((entry) => entry.start))].sort((a, b) => a - b);
    for (let index = 1; index < starts.length; index += 1) {
      const diff = starts[index] - starts[index - 1];
      if (diff < 1 || diff > 12) continue;
      const stray = column.filter((entry) => entry.start === starts[index]);
      const anchor = column.filter((entry) => entry.start === starts[index - 1]);
      const odd = stray.length <= anchor.length ? stray : anchor;
      flags.push(
        makeFlag(ix, "ragged-edges", odd[0].el, {
          msg: `headings in one column start at ${starts[index - 1]}px and ${starts[index]}px (${round1(diff)}px apart)`,
          measure: { starts, kind: "headings", count: column.length },
          guides: column.map((entry) => guide(entry.el, "magenta")),
        }),
      );
      flags[flags.length - 1].csig = "headings";
    }
  }
  return flags;
}

function row0Width(spots) {
  return spots[0].row.w;
}

/** A text line on `el`'s line that ends at or before its left edge. */
function endsBefore(el) {
  return ([x, y, w, h]) =>
    x + w <= el.x + 1 && Math.min(y + h, bottom(el)) - Math.max(y, el.y) > Math.min(h, el.h) * 0.5;
}

/** The text lines laid out before `el` in its parent: the parent's own, then earlier siblings'. */
function linesBefore(ix, el) {
  const parent = ix.els[el.p];
  if (!parent) return [];
  const lines = [...(parent.text || [])];
  const gather = (node, depth) => {
    if (!isVisible(node)) return;
    lines.push(...(node.text || []));
    if (depth < 3) for (const i of ix.kids[node.i]) gather(ix.els[i], depth + 1);
  };
  for (const i of ix.kids[parent.i]) {
    if (i >= el.i) break;
    gather(ix.els[i], 0);
  }
  return lines;
}

/**
 * Whether a repeated child's x is set by the words before it rather than by a
 * column: an inline element running on after words in its own line (a field's
 * required "*", the " — " after a legal term's `<dt>`, a link mid-sentence),
 * or a glyph closing a box that fits its own label ("Edit details ⌄"), where
 * the box is what lines up. Most of the audit's 56 dismissed `ragged-column`
 * flags were one of the two. A caret that is its own item in the row, after a
 * name, is neither, and is still judged.
 */
function placedByWords(ix, el, row) {
  const parent = ix.els[el.p];
  if (!parent) return false;
  const before = endsBefore(el);
  if (/^inline/.test(el.disp)) return linesBefore(ix, el).some(before);
  if (parent.i === row.i || !(parent.text || []).some(before)) return false;
  return right(contentBox(parent)) - right(el) <= 1;
}

export function checkRaggedColumns(ix) {
  const flags = [];
  for (const el of ix.els) {
    if (!isVisible(el)) continue;
    const kids = flowKids(ix, el).filter((kid) => kid.h > 1);
    if (kids.length < 3 || !isVerticalStack(kids)) continue;
    const bySig = new Map();
    for (const kid of kids) {
      const sig = ix.sigOf(kid);
      if (!bySig.has(sig)) bySig.set(sig, []);
      bySig.get(sig).push(kid);
    }
    for (const rows of bySig.values()) {
      if (rows.length < 3) continue;
      const widths = rows.map((row) => row.w);
      if (Math.max(...widths) - Math.min(...widths) > 2) continue;
      const positions = new Map();
      for (const row of rows) {
        const seen = new Set();
        const walk = (node, depth) => {
          if (depth > 6) return;
          for (const kidIndex of ix.kids[node.i]) {
            const kid = ix.els[kidIndex];
            if (!isVisible(kid)) continue;
            const sig = ix.sigOf(kid);
            const columnish =
              kid.interactive ||
              kid.replaced ||
              (isPainted(kid) && kid.w < row.w * 0.3) ||
              (kid.label && kid.label.length <= 2 && kid.w < 32);
            if (
              columnish &&
              kid.w < row.w * 0.5 &&
              !seen.has(sig) &&
              !placedByWords(ix, kid, row)
            ) {
              seen.add(sig);
              if (!positions.has(sig)) positions.set(sig, []);
              positions.get(sig).push({ kid, row, l: kid.x - row.x, r: right(row) - right(kid) });
            }
            walk(kid, depth + 1);
          }
        };
        walk(row, 0);
      }
      for (const [sig, spots] of positions) {
        if (spots.length < 3) continue;
        const ls = spots.map((spot) => spot.l);
        const rs = spots.map((spot) => spot.r);
        const lSpread = Math.max(...ls) - Math.min(...ls);
        const rSpread = Math.max(...rs) - Math.min(...rs);
        if (lSpread <= 2 || rSpread <= 2) continue;
        const cs = spots.map((spot) => spot.kid.x + spot.kid.w / 2 - spot.row.x);
        // Centred in a fixed column (a day number under a weekday) is aligned.
        if (Math.max(...cs) - Math.min(...cs) <= 2) continue;
        // A zigzag layout alternates sides on purpose; a wandering caret moves
        // a fraction of the row.
        if (Math.min(lSpread, rSpread) > row0Width(spots) * 0.4) continue;
        const xs = spots.map((spot) => round1(spot.kid.x));
        flags.push(
          makeFlag(ix, "ragged-column", spots[0].kid, {
            msg: `the same ${spots[0].kid.tag} sits at x = ${xs.slice(0, 6).join("/")} across ${spots.length} repeated rows`,
            measure: { xs, leftSpread: round1(lSpread), rightSpread: round1(rSpread), child: sig },
            guides: spots.slice(0, 8).map((spot) => guide(spot.kid, "magenta")),
          }),
        );
        flags[flags.length - 1].csig = ix.sigOf(el);
      }
    }
  }
  return flags;
}
