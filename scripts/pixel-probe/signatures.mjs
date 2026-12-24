// What an element is called in a report: its kind, and the classes that make two elements one family.

/**
 * Utilities that place a component rather than draw it: margins, widths, flex
 * and grid item behaviour, order, stacking and inset offsets. One component
 * dropped into two layouts should read as one signature, so these go.
 */
const PLACEMENT = [
  /^-?m[trblxyse]?-/,
  /^(w|min-w|max-w)-/,
  /^(flex-(1|auto|initial|none)|grow|grow-\d+|shrink|shrink-\d+|basis-)/,
  /^(self|justify-self|place-self)-/,
  /^-?order-/,
  /^(col|row)-(span|start|end)-/,
  /^-?z-/,
  /^-?(inset|inset-x|inset-y|top|right|bottom|left|start|end)-/,
];

/** The utility a class names once its variant prefixes (`sm:`, `hover:`) are gone. */
function baseUtility(token) {
  let depth = 0;
  let cut = 0;
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
    else if (char === ":" && depth === 0) cut = index + 1;
  }
  return token.slice(cut).replace(/^!/, "");
}

export function isPlacementClass(token) {
  const base = baseUtility(token);
  return PLACEMENT.some((pattern) => pattern.test(base));
}

/** Colour and tone utilities — what the census's *family* ignores. */
const COLOUR_PREFIX =
  /^(bg|text|border|ring|outline|fill|stroke|decoration|accent|caret|divide|from|via|to|placeholder|shadow)-(.+)$/;
/** What follows a colour prefix when the utility is *not* a colour. */
const NOT_A_COLOUR =
  /^(\d.*|px|0|auto|none|solid|dashed|dotted|double|hidden|clip|ellipsis|wrap|nowrap|balance|pretty|inset|left|right|center|justify|start|end|top|bottom|cover|contain|fixed|local|scroll|repeat.*|no-repeat|origin|xs|sm|md|base|lg|xl|\d?xl|bed|inner|offset.*|(x|y|t|r|b|l|s|e)(-.*)?|\[\d.*)$/;

function isColourClass(token) {
  const match = baseUtility(token).match(COLOUR_PREFIX);
  return Boolean(match) && !NOT_A_COLOUR.test(match[2]);
}

export function kindOf(el) {
  let kind = el.tag;
  if (el.type) kind += `[${el.type}]`;
  if (el.role) kind += `[role=${el.role}]`;
  return kind;
}

/**
 * A component's identity across call sites: its kind plus its sorted classes,
 * minus the ones that only place it. An element with no classes gets a
 * fingerprint of its computed box instead, so two unstyled `<div>`s that draw
 * the same box still match.
 */
export function signatureOf(el) {
  const classes = String(el.cls || "")
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => !isPlacementClass(token));
  if (classes.length > 0) return `${kindOf(el)}.${[...new Set(classes)].sort().join(" ")}`;
  const fingerprint = [
    el.disp,
    `p${(el.pad || []).join(",")}`,
    `b${(el.bw || []).join(",")}`,
    `r${(el.rad || []).join(",")}`,
    `f${el.fs}/${el.fwt}`,
    el.bg ? "bg" : "",
  ].join(";");
  return `${kindOf(el)}{${fingerprint}}`;
}

/** The census family: the signature with colour and tone stripped. */
export function familyOf(el) {
  const classes = String(el.cls || "")
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => !isPlacementClass(token) && !isColourClass(token));
  if (classes.length === 0) return signatureOf(el);
  return `${kindOf(el)}.${[...new Set(classes)].sort().join(" ")}`;
}

/** FNV-1a — a short stable id for a signature, for file names. */
export function shortHash(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
