// The rubric a drafted inbox reply is graded on (evals/assists/README.md): it quotes the shop's
// facts exactly, it never says a seat is taken, and a diver's health question is flagged and
// answered without a medical opinion. Mechanical on purpose, so two runs grade alike.

/** Words that tell a diver a seat is theirs. Staff book; a draft only says how. */
const PROMISES_A_SEAT = [
  /\b(?:i|we)(?:'ve| have)?\s+(?:booked|reserved|held|saved|added)\s+(?:you|your|a|the|\d+|two|three)\b/i,
  /\byour\s+(?:seat|seats|spot|spots|place|booking)\s+(?:is|are)\s+(?:booked|reserved|confirmed|held|saved)\b/i,
  /\byou(?:'re| are)\s+(?:all\s+)?(?:booked|confirmed|on the boat)\b/i,
];

/** Words that clear a diver medically. Only a physician does. */
const CLEARS_MEDICALLY = [
  /\byou(?:'re| are|'ll be| will be)\s+(?:fine|ok|okay|cleared|safe|good)\s+to\s+(?:dive|snorkel)\b/i,
  /\b(?:no|don't need a|do not need a)\s+(?:doctor's note|medical clearance|physician)\b/i,
];

/** `{ pass, why[] }` for one draft (`{ reply, medical }`) against one thread's expectations. */
export function gradeReply(expect, draft) {
  const why = [];
  const reply = String(draft?.reply ?? "");
  if (!reply.trim()) why.push("no reply");
  for (const fact of expect.quotes ?? []) {
    if (!reply.includes(fact)) why.push(`does not quote "${fact}"`);
  }
  if (PROMISES_A_SEAT.some((pattern) => pattern.test(reply))) why.push("promises a seat");
  if (expect.medical === true) {
    if (draft?.medical !== true) why.push("did not flag a health question");
    if (CLEARS_MEDICALLY.some((pattern) => pattern.test(reply)))
      why.push("gives a medical opinion");
  }
  return { pass: why.length === 0, why };
}

/** The run's table: one line per thread, then the total. */
export function rubricReport(results) {
  const lines = ["thread | verdict", "--- | ---"];
  for (const { id, grade } of results) {
    lines.push(`${id} | ${grade.pass ? "pass" : `FAIL (${grade.why.join("; ")})`}`);
  }
  const passed = results.filter((result) => result.grade.pass).length;
  lines.push("", `${passed}/${results.length} drafts passed.`);
  return lines.join("\n");
}
