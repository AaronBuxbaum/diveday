import postcss from "postcss";

/**
 * `globals.css` read as rules rather than as text: the blocks at the top level, the rules outside
 * every cascade layer, the rules in `@layer base`, and a block's own declarations. Each block keeps
 * the line it starts on.
 *
 * @typedef {{ prelude: string, body: string, line: number }} CssBlock
 */

/** `css` with each comment replaced by its own line breaks, so every later line keeps its number. */
export function withoutCssComments(css) {
  const comments = [];
  postcss.parse(css).walkComments((comment) => {
    const { start, end } = comment.source ?? {};
    if (start?.offset !== undefined && end?.offset !== undefined) {
      comments.push([start.offset, end.offset]);
    }
  });
  let result = css;
  for (const [start, end] of comments.reverse()) {
    result =
      result.slice(0, start) + result.slice(start, end).replace(/[^\n]/g, "") + result.slice(end);
  }
  return result;
}

function isBlockNode(node) {
  return node.type === "rule" || (node.type === "atrule" && node.nodes !== undefined);
}

function bodyOf(node) {
  return postcss.root({ nodes: node.nodes, raws: node.raws }).toString();
}

function preludeOf(node) {
  if (node.type === "rule") return (node.raws.selector?.value ?? node.selector).trim();
  return `@${node.name}${node.raws.afterName ?? ""}${node.raws.params?.value ?? node.params}`.trim();
}

/** @returns {CssBlock} */
function blockOf(node) {
  return { prelude: preludeOf(node), body: bodyOf(node), line: node.source?.start?.line ?? 1 };
}

function blocksIn(nodes = []) {
  return nodes.filter(isBlockNode).map(blockOf);
}

/** @returns {CssBlock[]} the `prelude { body }` blocks at the top level of `css`. */
export function topLevelBlocks(css) {
  return blocksIn(postcss.parse(css).nodes);
}

/**
 * @returns {CssBlock[]} every style rule outside any cascade layer; `@media`, `@supports` and
 * `@container` are walked into, every other at-rule is layered or emits nothing.
 */
export function unlayeredRules(css) {
  const walk = (nodes = []) =>
    nodes.flatMap((node) => {
      if (node.type === "atrule") {
        return /^@(media|supports|container)\b/.test(preludeOf(node)) ? walk(node.nodes) : [];
      }
      return node.type === "rule" ? [blockOf(node)] : [];
    });
  return walk(postcss.parse(css).nodes);
}

/** @returns {CssBlock[]} the style rules inside the stylesheet's direct `@layer base` blocks. */
export function baseLayerRules(css) {
  return postcss.parse(css).nodes.flatMap((node) => {
    if (node.type !== "atrule" || preludeOf(node) !== "@layer base") return [];
    return blocksIn(node.nodes);
  });
}

/** @returns {Record<string, string>} a declaration block's `property: value` pairs, whitespace-normalised. */
export function declarations(body) {
  const rule = postcss.parse(`__declarations__ {${body}}`).first;
  if (rule?.type !== "rule") return {};
  return Object.fromEntries(
    (rule.nodes ?? [])
      .filter((node) => node.type === "decl")
      .map((declaration) => [
        declaration.prop.trim(),
        `${declaration.value}${declaration.important ? " !important" : ""}`
          .trim()
          .replace(/\s+/g, " "),
      ]),
  );
}
