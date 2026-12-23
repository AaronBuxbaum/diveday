/**
 * A place that breaks a fixed limit says so in its own file: a comment opening
 * `allow-<guard>: <why>`, trailing the line or in the comments directly above it. A guard
 * refuses an untagged breach, a tag with no reason and a tag whose breach is gone.
 */

const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|\{\/\*)/;
const HASH_COMMENT_LINE = /^\s*#/;
const QUOTES = ['"', "'", "`"];

/** Whether `before` leaves no string open, so what follows it can start a comment. */
const outsideStrings = (before) =>
  QUOTES.every((quote) => (before.split(quote).length - 1) % 2 === 0);

/**
 * Every `allow-<guard>` tag in a source file: the line it is written on, the line it covers
 * (both 1-based) and its reason, `""` when it gave none.
 *
 * @param {string} source
 * @param {string} guard
 * @param {{ hash?: boolean }} [options] `hash` for files whose comments start with `#`
 */
export function exceptionTags(source, guard, { hash = false } = {}) {
  const comment = hash ? HASH_COMMENT_LINE : COMMENT_LINE;
  const opener = hash ? "#" : String.raw`\/\/|\{\/\*|\/\*|^\s*\*`;
  const tag = new RegExp(String.raw`(${opener})\s*allow-${guard}(?![\w-])(?::(.*))?`);
  const lines = source.split("\n");
  return lines.flatMap((text, index) => {
    const found = tag.exec(text);
    if (!found) return [];
    const before = text.slice(0, found.index);
    if (!outsideStrings(before)) return [];
    let covered = index;
    if (before.trim() === "") {
      do covered += 1;
      while (covered < lines.length && comment.test(lines[covered]));
    }
    const why = (found[2] ?? "").replace(/\*\/\}?\s*$/, "").trim();
    return [{ line: index + 1, covers: covered + 1, why }];
  });
}

const noReason = (file, guard, tag) =>
  `${file}:${tag.line}: allow-${guard} gives no reason. Write \`allow-${guard}: <why>\`.`;

/**
 * Holds one file's breaches against its tags.
 *
 * @param {{ file: string, source: string, guard: string,
 *   breaches: { line: number, message: string }[] }} held
 * @returns {string[]} one sentence per problem
 */
export function judgeTags({ file, source, guard, breaches, hash }) {
  const tags = exceptionTags(source, guard, { hash });
  const covered = new Set(tags.map((tag) => tag.covers));
  const breached = new Set(breaches.map((breach) => breach.line));
  return [
    ...breaches
      .filter((breach) => !covered.has(breach.line))
      .map((breach) => `${file}:${breach.line}: ${breach.message}`),
    ...tags.filter((tag) => tag.why === "").map((tag) => noReason(file, guard, tag)),
    ...tags
      .filter((tag) => !breached.has(tag.covers))
      .map(
        (tag) =>
          `${file}:${tag.line}: allow-${guard} tag with nothing to allow here — delete it.`,
      ),
  ];
}

/**
 * {@link judgeTags} for a limit on the whole file, where the tag may sit anywhere in it.
 *
 * @param {{ file: string, source: string, guard: string, breach: string | null,
 *   hash?: boolean }} held `breach` is the refusal of an untagged file, or `null` within limits
 */
export function judgeFileTag({ file, source, guard, breach, hash }) {
  const tags = exceptionTags(source, guard, { hash });
  if (tags.length === 0) return breach ? [`${file}: ${breach}`] : [];
  return [
    ...tags.filter((tag) => tag.why === "").map((tag) => noReason(file, guard, tag)),
    ...(breach
      ? []
      : tags.map(
          (tag) =>
            `${file}:${tag.line}: allow-${guard} tag with nothing to allow here — delete it.`,
        )),
  ];
}
