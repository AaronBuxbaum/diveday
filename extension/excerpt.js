// Cuts a signed-in page's text down to the lines about the person searched
// for, before it leaves the browser. Run in the service worker on the text
// `readAgencyPage` (fill.js) returned; each function stands alone, as the
// page-side scripts do.

/**
 * Only the part of an eLearning page about the student searched for, read
 * with the staffer's PADI sign-in, whose other rows are other students' and
 * not DiveDay's to take. Each line carrying the student's email, the line
 * naming them just above it (first and last name, accents and case aside,
 * within the `AFTER` lines the server reads as one record), and the lines
 * under it that are a course, a status or a date, never past `AFTER` lines
 * from the name line (or the email's, with no name line above it), the
 * record the server reads (src/lib/training/elearning-check.ts). Never a line
 * carrying any other address, never past one, never a line with no course,
 * status or digit on it (the next student's name), and never the line just
 * above another address, which names that address's student, unless it is a
 * status alone ("Complete"), which is this student's.
 * When no line carries the email, only the lines saying why (no result, a
 * count, a sign-in), at most `WHY_LINES`, none with an address on it.
 * @param {string} text
 * @param {string} email
 * @param {string} firstName
 * @param {string} lastName
 */
function excerptAround(text, email, firstName, lastName) {
  const AFTER = 6;
  const WHY_LINES = 10;
  // An address as the server reads one: never brackets or punctuation around it.
  const ADDRESS = /[^\s@,;:()<>]+@[^\s@,;:()<>]+\.[a-z]{2,}/gi;
  const COUNT = /(^| )\d+ (students?|results?|records?)( found)?( |$)/;
  const WHY =
    /(^| )(no results?|no records?|no matching|no students?|not found|could not find|unable to find|0 results|sign ?in|log ?in|password|session (has )?expired)( |$)/;
  // The server's status words (src/lib/training/elearning-check.ts), folded.
  const STATUS_WORDS = [
    "incomplete",
    "not complete",
    "not completed",
    "in progress",
    "not started",
    "pending",
    "expired",
    "refunded",
    "revoked",
    "cancelled",
    "canceled",
    "suspended",
    "started",
    "partial",
    "assigned",
    "enrolled",
    "awaiting",
    "due",
    "complete by",
    "complete",
    "completed",
    "status",
    "progress",
  ];
  const COURSE =
    /(^| )(diver|course|online|elearning|e learning|open water|advanced|rescue|master|divemaster|instructor|specialty|enriched|nitrox|refresher|reactivate|tec|scuba)( |$)/;
  const fold = (value) =>
    ` ${String(value || "")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()} `;
  const addressesOn = (line) =>
    (line.match(ADDRESS) || []).map((address) => address.replace(/[.,;:)>]+$/, "").toLowerCase());
  const wanted = email.trim().toLowerCase();
  const lines = text.split(/\r?\n/);
  const folded = lines.map(fold);
  const others = lines.map((line) => addressesOn(line).some((address) => address !== wanted));
  const carries = lines.map((line) => addressesOn(line).includes(wanted));
  const first = fold(firstName);
  const last = fold(lastName);
  const names = (index) => {
    const line = fold(lines[index].replace(ADDRESS, " "));
    return first.trim() !== "" && last.trim() !== "" && line.includes(first) && line.includes(last);
  };
  const hasStatus = (index) => STATUS_WORDS.some((word) => folded[index].includes(` ${word} `));
  /** A status and nothing else: "Complete", "In progress", "100%". */
  const statusOnly = (index) => {
    let rest = folded[index];
    for (const word of STATUS_WORDS) rest = rest.split(` ${word} `).join(" ");
    return folded[index].trim() !== "" && rest.replace(/\d{1,3}/g, " ").trim() === "";
  };
  /** A line a record of this student's may run on with: a course, a status or a date. */
  const recordLine = (index) =>
    /\d/.test(lines[index]) || hasStatus(index) || COURSE.test(folded[index]);
  const keep = new Set();
  lines.forEach((_, index) => {
    if (!carries[index] || others[index]) return;
    keep.add(index);
    // The student's name line above, when the address sits under it: the
    // record is then read from there, as the server reads it.
    let from = index;
    for (let at = index - 1; at >= Math.max(0, index - AFTER); at -= 1) {
      if (others[at] || carries[at]) break;
      if (names(at)) {
        for (let line = at; line < index; line += 1) keep.add(line);
        from = at;
        break;
      }
    }
    for (let at = index + 1; at <= Math.min(lines.length - 1, from + AFTER); at += 1) {
      if (others[at] || carries[at]) break;
      if (!recordLine(at)) break;
      // The line just above another address names that address's student,
      // unless it is a status alone, which is this student's.
      if (at + 1 < lines.length && others[at + 1] && !statusOnly(at)) break;
      keep.add(at);
    }
  });
  if (keep.size === 0) {
    return lines
      .filter(
        (_, index) => !others[index] && (WHY.test(folded[index]) || COUNT.test(folded[index])),
      )
      .slice(0, WHY_LINES)
      .join("\n");
  }
  return lines.filter((_, index) => keep.has(index)).join("\n");
}

/**
 * Only the part of a DiveChek page the server reads about the diver searched
 * for: each of their records, from the line naming them (first and last name
 * in either order, accents and case aside, or split over two labelled lines)
 * to the line where the server ends it (`readAgencyPage` in
 * src/lib/certifications/agency-check/): the first line that could be someone else's, or
 * the `recordLines`-th line under the name. Every other line comes back only
 * as the words on it that say why or how many ("no results", "2 divers
 * found", "sign in"), once each, above the records: never a neighbour's name,
 * birth date or card, and nothing around a count. A "no results" line
 * straight under a record, which unsays it for the server, comes back there
 * as its words. Read with the shop's own PADI sign-in, the rest of the page
 * is not DiveDay's to take. Only PADI's lookup is behind a sign-in, so only a
 * DiveChek page comes here (background.js).
 *
 * The excerpt must judge as the whole page does, verdict and evidence alike,
 * so it reads lines as the server does (spaces collapsed, blank lines gone),
 * ends a record with the server's own words (`DIVECHEK_RECORD` in
 * protocol.js), keeps a kept labelled name line's page partner, and puts a
 * `GAP` line, which ends a record and never pairs, between lines that were
 * not neighbors on the page.
 * @param {string} text
 * @param {string} firstName
 * @param {string} lastName
 */
function excerptAroundName(text, firstName, lastName) {
  const reading = globalThis.DiveDayCertCheck?.DIVECHEK_RECORD;
  if (!reading) throw new Error("excerptAroundName needs protocol.js");
  const GAP = "…";
  // foldText in src/lib/certifications/agency-check/.
  const fold = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}&]+/gu, " ")
      .trim();
  const hasWords = (line, phrase) => phrase.length > 0 && ` ${line} `.includes(` ${phrase} `);
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const first = fold(firstName);
  const last = fold(lastName);
  const raw = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const lines = raw.map(fold);

  // The words that say why or how many, each a whole phrase of the line.
  const noRecordWords = reading.noRecordWords.map(fold);
  const saysNoRecord = (line) => noRecordWords.some((phrase) => hasWords(line, phrase));
  const COUNT = /(?<=^| )\d+ divers?( found)?(?= |$)/g;
  const SIGN_IN = /(?<=^| )(sign ?in|log ?in|password|session (has )?expired)(?= |$)/g;
  const whyWords = (line) => [
    ...noRecordWords.filter((phrase) => hasWords(line, phrase)),
    ...[...line.matchAll(COUNT)].map((match) => match[0]),
    ...[...line.matchAll(SIGN_IN)].map((match) => match[0]),
  ];

  // Dates as the server reads them (`datesOn`).
  const DATE_ON_LINE =
    /(?<![\p{L}\p{N}])(?:(\d{4}) (\d{1,2}) (\d{1,2})|(\d{1,2}) (\d{1,2}) (\d{4})|(\d{1,2}) ([a-z]+) (\d{4})|([a-z]+) (\d{1,2}) (\d{4}))(?![\p{L}\p{N}])/gu;
  const monthNumber = (word) => {
    const index = reading.monthNames.findIndex(
      (name) =>
        word === name || word === name.slice(0, 3) || (name === "september" && word === "sept"),
    );
    return index === -1 ? null : index + 1;
  };
  const isoDate = (year, month, day) =>
    month < 1 || month > 12 || day < 1 || day > 31 ? null : `${year}-${month}-${day}`;
  const hasDate = (line) => {
    for (const m of line.matchAll(DATE_ON_LINE)) {
      /** @type {string | null} */
      let date = null;
      if (m[1]) {
        date = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
      } else if (m[4]) {
        const a = Number(m[4]);
        const b = Number(m[5]);
        const year = Number(m[6]);
        if (a > 12) date = isoDate(year, b, a);
        else if (b > 12) date = isoDate(year, a, b);
        else date = reading.dates === "mdy" ? isoDate(year, a, b) : isoDate(year, b, a);
      } else if (m[7]) {
        const month = monthNumber(m[8]);
        date = month ? isoDate(Number(m[9]), month, Number(m[7])) : null;
      } else if (m[10]) {
        const month = monthNumber(m[10]);
        date = month ? isoDate(Number(m[12]), month, Number(m[11])) : null;
      }
      if (date) return true;
    }
    return false;
  };

  // A record's words as the server reads them (`readAgencyPage`).
  const levelWording = reading.levelWording.map(fold);
  const listedWording = reading.listedWording.map(fold);
  const limiting = reading.limitingWords.map(fold);
  const furniture = reading.furnitureWords.map(fold);
  const controls = reading.searchControlLines.map(fold);
  const trainer = reading.trainerWords.map(fold);
  const recordLineWords = new Set(reading.recordLineWords);
  const withoutCardNames = (line) =>
    listedWording
      .reduce((rest, phrase) => ` ${rest} `.split(` ${phrase} `).join(" "), line)
      .replace(/ +/g, " ")
      .trim();
  const isFurniture = (line) =>
    furniture.some((phrase) => line === phrase || line.startsWith(`${phrase} `)) ||
    controls.some((control) => line === control);
  const limits = (line) => limiting.some((word) => hasWords(withoutCardNames(line), word));
  const ratingWords = (line) =>
    levelWording.some((phrase) => hasWords(line, phrase)) ||
    listedWording.some((phrase) => hasWords(line, phrase)) ||
    limiting.some((word) => hasWords(line, word));
  const recordLinePhrases = [...levelWording, ...listedWording, ...limiting].sort(
    (a, b) => b.length - a.length,
  );
  const isRecordLine = (line) => {
    let rest = ` ${line} `;
    for (const phrase of recordLinePhrases) rest = rest.split(` ${phrase} `).join("  ");
    return rest
      .trim()
      .split(/ +/)
      .every((word) => !word || /\p{N}/u.test(word) || recordLineWords.has(word));
  };

  // The diver's name on one line, as the server reads it.
  const forward = new RegExp(`(^| )${escapeRegExp(first)}( \\S+)* ${escapeRegExp(last)}( |$)`);
  const reversed = new RegExp(`(^| )${escapeRegExp(last)} ?, ?${escapeRegExp(first)}( |$)`);
  const commaFolded = raw.map((line) =>
    line
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}&,]+/gu, " ")
      .replace(/ ?, ?/g, " , ")
      .trim(),
  );
  const namesDiver = (index) => forward.test(lines[index]) || reversed.test(commaFolded[index]);

  // A name split over two adjacent labelled lines, as the server reads it
  // (`splitNamesOf`): paired top to bottom once, a pair with a stray labelled
  // line beside it refused.
  const partOf = (index) => {
    for (const part of ["given", "family"]) {
      for (const label of reading.nameLabels[part]) {
        if (!lines[index].startsWith(`${label} `)) continue;
        const labelWords = label.split(" ").length;
        const tokens = raw[index].split(" ").filter(Boolean);
        let consumed = 0;
        let at = 0;
        while (at < tokens.length && consumed < labelWords) {
          consumed += fold(tokens[at]).split(" ").filter(Boolean).length;
          at += 1;
        }
        if (consumed !== labelWords) return null;
        return { part, words: lines[index].slice(label.length + 1).split(" ") };
      }
    }
    return null;
  };
  const parts = lines.map((_, index) => partOf(index));
  const partner = new Map();
  for (let index = 0; index + 1 < parts.length; ) {
    const a = parts[index];
    const b = parts[index + 1];
    if (a && b && a.part !== b.part) {
      partner.set(index, index + 1);
      partner.set(index + 1, index);
      index += 2;
    } else {
      index += 1;
    }
  }
  const stray = (index) => parts[index] != null && !partner.has(index);
  const firstWords = first.split(" ");
  const lastWords = last.split(" ");
  const splitNameAt = (index) => {
    if (partner.get(index) !== index + 1 || stray(index - 1) || stray(index + 2)) return false;
    const a = parts[index];
    const b = parts[index + 1];
    if (!a || !b) return false;
    const given = a.part === "given" ? a : b;
    const family = a.part === "given" ? b : a;
    if (
      given.words.slice(0, firstWords.length).join(" ") !== first ||
      family.words.slice(-lastWords.length).join(" ") !== last ||
      given.words.length > firstWords.length + reading.splitNameExtraWords ||
      family.words.length > lastWords.length + reading.splitNameExtraWords
    ) {
      return false;
    }
    const name = `${given.words.join(" ")} ${family.words.join(" ")}`;
    return !/\p{N}/u.test(name) && !ratingWords(name) && !trainer.some((w) => hasWords(name, w));
  };

  // Each record of the diver's, ended where the server ends a DiveChek record.
  const kept = new Map();
  const below = new Map();
  if (first !== "" && last !== "") {
    for (let index = 0; index < lines.length; index += 1) {
      const split = splitNameAt(index);
      if (!split && !namesDiver(index)) continue;
      const nameEnd = split ? index + 1 : index;
      const ownDate = !split && hasDate(lines[index]);
      let to = nameEnd + 1;
      while (to < lines.length && to <= nameEnd + reading.recordLines) {
        const line = lines[to];
        if (saysNoRecord(line)) break;
        if (isFurniture(line)) {
          if (limits(line)) to += 1;
          break;
        }
        if (split && !isRecordLine(line)) break;
        if (namesDiver(to) || splitNameAt(to)) break;
        const birthDateLine = to === nameEnd + 1 && !ownDate && hasDate(line);
        if (!birthDateLine && !ratingWords(line) && (!/\d/.test(line) || hasDate(line))) break;
        to += 1;
      }
      for (let at = index; at < to; at += 1) kept.set(at, raw[at]);
      if (to < lines.length && saysNoRecord(lines[to])) below.set(to, whyWords(lines[to])[0]);
    }
  }
  // Labelled name lines keep their page pairing: a kept line's partner, and a
  // stray labelled line beside a kept pair, are kept with it.
  for (const index of [...kept.keys()]) {
    const other = partner.get(index);
    if (other === undefined) continue;
    kept.set(other, raw[other]);
    const above = Math.min(index, other) - 1;
    const under = Math.max(index, other) + 1;
    if (stray(above)) kept.set(above, raw[above]);
    if (stray(under)) kept.set(under, raw[under]);
  }

  const why = new Set();
  lines.forEach((line, index) => {
    if (!kept.has(index)) for (const words of whyWords(line)) why.add(words);
  });
  const out = [...why];
  let previous = null;
  const indices = [...new Set([...kept.keys(), ...below.keys()])].sort((a, b) => a - b);
  for (const index of indices) {
    const whole = kept.has(index);
    // A "no results" line's words sit straight under their record, and
    // nothing runs on from them.
    if (previous !== null && (index !== previous + 1 || !kept.has(previous))) out.push(GAP);
    out.push(whole ? kept.get(index) : below.get(index));
    previous = index;
  }
  return out.join("\n");
}

globalThis.DiveDayCertCheck = Object.assign(globalThis.DiveDayCertCheck || {}, {
  excerptAround,
  excerptAroundName,
});
