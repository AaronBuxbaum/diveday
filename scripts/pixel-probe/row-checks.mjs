// Controls that share a row: one height, one baseline.
import { left, overlapX, overlapY, right, round1 } from "./geometry.mjs";
import {
  baselineOf,
  firstTextLine,
  flowKids,
  guide,
  isControl,
  isInFlow,
  isPainted,
  isVisible,
  makeFlag,
  textLineCount,
} from "./page-index.mjs";

/**
 * The element a box sits in a *row* of: its parent, unless that parent wraps it
 * tightly (a `<form>` around a button, a `<div>` around an input), in which
 * case the wrapper is what sits in the row.
 */
function rowUnit(ix, el) {
  let unit = el;
  let parent = ix.els[unit.p];
  while (
    parent &&
    !isPainted(parent) &&
    Math.abs(parent.w - unit.w) <= 2 &&
    Math.abs(parent.h - unit.h) <= 2
  ) {
    unit = parent;
    parent = ix.els[unit.p];
  }
  return { unit, owner: parent };
}

/** A painted track whose visible children are all controls: a segmented control, a pager. */
function isComposite(ix, el) {
  if (!isPainted(el) || el.interactive) return false;
  const kids = flowKids(ix, el);
  return kids.length >= 2 && kids.every((kid) => isControl(kid) || !isVisible(kid));
}

function rowGroups(ix) {
  const groups = new Map();
  const add = (owner, member) => {
    if (!owner) return;
    if (!groups.has(owner.i)) groups.set(owner.i, []);
    groups.get(owner.i).push(member);
  };
  for (const el of ix.els) {
    if (!isVisible(el)) continue;
    if (isControl(el) || isComposite(ix, el)) {
      const parent = ix.els[el.p];
      if (parent && isComposite(ix, parent)) continue;
      const { unit, owner } = rowUnit(ix, el);
      add(owner, { kind: "control", el, unit });
    } else if (
      (el.text || []).length > 0 &&
      !el.interactive &&
      !isPainted(el) &&
      isInFlow(el) &&
      el.disp !== "inline"
    ) {
      const { unit, owner } = rowUnit(ix, el);
      add(owner, { kind: "text", el, unit });
    }
  }
  return groups;
}

function sameLine(a, b) {
  const overlap = overlapY(a, b);
  return overlap > Math.min(a.h, b.h) * 0.5 && overlapX(a, b) <= 0.5;
}

export function checkRows(ix, enabled) {
  const flags = [];
  for (const [ownerIndex, members] of rowGroups(ix)) {
    const owner = ix.els[ownerIndex];
    if (/column/.test(owner.fd) && /flex/.test(owner.disp)) {
      // A column stacks its children; nothing in it shares a line.
      continue;
    }
    const controls = members.filter((member) => member.kind === "control");
    if (enabled.has("mismatched-controls") && controls.length >= 2) {
      const lines = [];
      for (const member of controls) {
        const line = lines.find((known) => known.some((other) => sameLine(other.el, member.el)));
        if (line) line.push(member);
        else lines.push([member]);
      }
      for (const line of lines) {
        if (line.length < 2) continue;
        const single = line.filter((member) => textLineCount(ix, member.el) <= 1);
        if (single.length < 2) continue;
        const heights = single.map((member) => member.el.h);
        const fonts = single
          .map((member) => firstTextLine(ix, member.el)?.owner.fs ?? member.el.fs)
          .filter((size) => size > 0);
        const heightSpread = Math.max(...heights) - Math.min(...heights);
        const fontSpread = fonts.length > 1 ? Math.max(...fonts) - Math.min(...fonts) : 0;
        if (heightSpread < 2 && fontSpread < 1) continue;
        const odd = single.reduce((a, b) => (a.el.h < b.el.h ? a : b));
        flags.push(
          makeFlag(ix, "mismatched-controls", odd.el, {
            msg: `controls in one row: heights ${heights.map(round1).join("/")}px${
              fontSpread >= 1 ? `, text ${fonts.join("/")}px` : ""
            }`,
            measure: {
              heights: heights.map(round1),
              fonts,
              members: single.map((member) => ix.sigOf(member.el)),
            },
            guides: single.map((member) => guide(member.el, "magenta")),
          }),
        );
        flags[flags.length - 1].csig = ix.sigOf(owner);
      }
    }
    if (enabled.has("text-beside-control")) {
      for (const textMember of members.filter((member) => member.kind === "text")) {
        const text = textMember.el;
        const firstLine = text.text[0];
        const lineH = firstLine[3];
        for (const controlMember of controls) {
          const control = controlMember.el;
          if (control.h < lineH + 6) continue;
          const tBox = textMember.unit;
          if (overlapX(tBox, controlMember.unit) > 0.5) continue;
          const gapX = Math.max(
            left(controlMember.unit) - right(tBox),
            left(tBox) - right(controlMember.unit),
          );
          // In a flex row they share a line however far `justify-between`
          // spreads them (the SectionCard header); elsewhere, only neighbours.
          const flexRow = /flex/.test(owner.disp) && !/column/.test(owner.fd);
          if (!flexRow && gapX > 48) continue;
          if (overlapY(tBox, controlMember.unit) <= 0) continue;
          // Side by side means the words themselves: the first line has to
          // share some height with the control and stay out of its column. A
          // `<label>` wrapping a caption and its field runs its *box* beside
          // the row's button while its words sit above both — every one of
          // the 20 flags the audit gave this check was that stacked caption.
          const line = { x: firstLine[0], y: firstLine[1], w: firstLine[2], h: lineH };
          if (overlapY(line, control) <= 0.5 || overlapX(line, control) > 0.5) continue;
          const controlCentre = control.y + control.h / 2;
          const lineCentre = firstLine[1] + firstLine[3] / 2;
          const blockCentre = text.y + text.h / 2;
          const textBaseline = text.asc ? firstLine[1] + text.asc[0] : null;
          const controlBaseline = baselineOf(ix, control);
          const deviations = [
            Math.abs(lineCentre - controlCentre),
            Math.abs(blockCentre - controlCentre),
          ];
          if (textBaseline !== null && controlBaseline !== null) {
            deviations.push(Math.abs(textBaseline - controlBaseline));
          }
          const best = Math.min(...deviations);
          if (best <= 1.5) continue;
          flags.push(
            makeFlag(ix, "text-beside-control", text, {
              severity: best >= 2 ? "S2" : "S3",
              msg: `text sits ${round1(lineCentre - controlCentre)}px ${
                lineCentre < controlCentre ? "above" : "below"
              } the centre of the ${round1(control.h)}px control beside it (no centre or baseline agrees)`,
              measure: {
                deviation: round1(best),
                lineCentre: round1(lineCentre - controlCentre),
                baseline:
                  textBaseline !== null && controlBaseline !== null
                    ? round1(textBaseline - controlBaseline)
                    : null,
                control: ix.sigOf(control),
                align: owner.ai,
              },
              guides: [
                guide(text, "magenta"),
                guide(control, "orange"),
                guide(
                  [text.x, controlCentre, Math.max(right(control), right(text)) - text.x, 0.01],
                  "green",
                ),
              ],
            }),
          );
          flags[flags.length - 1].csig = ix.sigOf(owner);
          break;
        }
      }
    }
  }
  return flags;
}
