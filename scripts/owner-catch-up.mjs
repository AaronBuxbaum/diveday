// The closing message of an unattended run opens with what waits for Aaron, in words he can act on
// without reading code: a "Waiting on Aaron" block, "nothing" or one bullet per call carrying its
// pick, its evidence and its risk, with no commit hash, file path or code in it.

export const CATCH_UP_HEADING = /^\W*Waiting on Aaron\b/im;

const SHA = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/;
const PATH =
  /(?:^|[\s(])\.?(?:src|scripts|docs|e2e|evals|claude|agents|github|drizzle|infra|public)\/|\b[\w-]+\.(?:mjs|tsx?|jsx?|json|ya?ml|md|sql|css)\b/;

/** The block under the heading: its own line's text and the lines up to the first blank line. */
export function catchUpBlock(message) {
  const text = String(message ?? "").replace(/\r\n/g, "\n");
  const match = CATCH_UP_HEADING.exec(text);
  if (!match) return null;
  const rest = text.slice(match.index).split("\n");
  const block = [rest[0]];
  for (const line of rest.slice(1)) {
    if (line.trim() === "" && block.length > 1) break;
    if (line.trim() !== "") block.push(line);
  }
  return block;
}

/** Every way the closing message misses the contract, as sentences. Empty means it holds. */
export function catchUpProblems(message) {
  const block = catchUpBlock(message);
  if (!block) return ['open with a "Waiting on Aaron" block: "nothing", or one bullet per call'];
  const problems = [];
  if (String(message).trimStart().search(CATCH_UP_HEADING) !== 0) {
    problems.push('"Waiting on Aaron" is the first block of the message');
  }
  const bullets = block.slice(1).filter((line) => /^\s*(?:[-*]|\d+[.)])\s+/.test(line));
  const nothing = /\bnothing\b/i.test(block[0]) || /^\s*[-*]?\s*nothing\b/i.test(block[1] ?? "");
  if (bullets.length === 0 && !nothing) problems.push('say "nothing", or give one bullet per call');
  for (const bullet of bullets) {
    const missing = ["Pick", "Evidence", "Risk"].filter(
      (word) => !new RegExp(`\\b${word}:`, "i").test(bullet),
    );
    if (missing.length > 0) {
      problems.push(
        `"${bullet.trim().slice(0, 50)}" names its ${missing.join(", ")} ("Pick: …", "Evidence: …", "Risk: …")`,
      );
    }
  }
  for (const line of block) {
    if (line.includes("`"))
      problems.push(`"${line.trim().slice(0, 50)}" carries code; say it in words`);
    else if (SHA.test(line))
      problems.push(
        `"${line.trim().slice(0, 50)}" carries a commit hash; name the change in words`,
      );
    else if (PATH.test(line))
      problems.push(
        `"${line.trim().slice(0, 50)}" carries a file path; name the screen or the rule instead`,
      );
  }
  return problems;
}
