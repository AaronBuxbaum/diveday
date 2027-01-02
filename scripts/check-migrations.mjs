#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { migrationPathsAt, resolveBaseCommit, runGit } from "./previous-release-migrations.mjs";

/**
 * A migration may not break the deployment still live while the new one builds:
 * `scripts/vercel-build.mjs` runs `pnpm db:migrate` inside the production build, with no
 * approval step and no down migrations (docs/engineering/deploy-and-migrations-runbook.md).
 * This reads the SQL of every migration newer than the previous release and refuses the
 * statements the runbook's expand/contract rule forbids, unless the migration carries an
 * acknowledgement naming the statement and why it is safe.
 *
 * A regex-level, cooperative guard: it masks comments, string literals and quoted identifiers
 * before matching keyword shapes, and does not parse SQL, so deliberately assembled DDL
 * (`EXECUTE format(...)`) passes. Not covered, because the rule would fire on the common safe
 * case: `ADD CONSTRAINT ... FOREIGN KEY` and `... UNIQUE`, `DROP INDEX`, and `DROP
 * VIEW`/`FUNCTION`/`TRIGGER`.
 *
 * @guard migrations
 * @rule db
 */

const ROOT = process.cwd();
const MIGRATIONS_DIR = "drizzle";

/**
 * Migrations at or before this folder are not audited: it is the baseline, which creates every
 * table empty (ADR 20261121-one-baseline-migration). Folder names are timestamp-prefixed, so
 * the comparison is lexicographic.
 */
const GRANDFATHERED_THROUGH = "20261121075816_baseline";

/** The marker's sentinel. Namespaced and colon-joined so no prose contains it. */
const ACKNOWLEDGEMENT = "diveday:allow-destructive";

/**
 * Flips to `true` when the first pilot shop has real divers (a human decides). Until then a
 * `drop-column` may ship with the code that stops declaring the column, so the previous
 * release's schema is not consulted; this branch's schema always is.
 */
export const PILOT_HAS_REAL_DIVERS = false;

/** How much reason a marker must carry before it counts as one. */
const MINIMUM_REASON_LENGTH = 20;

/** An identifier as it survives masking (a quoted run of `I`s, or a bare word), against the uppercased, whitespace-collapsed statement. */
const IDENT = '(?:"[^"]*"|[A-Z_][A-Z0-9_$]*)';

/**
 * The `ADD COLUMN` clauses of one `ALTER TABLE`, each cut at the next action, so a defaulted
 * column beside a bare one (or a sibling `ALTER COLUMN ... SET DEFAULT`) cannot hide the
 * hazardous clause behind its keyword. `COLUMN` is required: reading bare `ADD <name>` would
 * also catch `ADD CONSTRAINT ... CHECK`, the expand-shaped remedy; drizzle always writes it.
 */
function addColumnClauses(statement) {
  return statement
    .split(/\bADD\s+COLUMN\b/)
    .slice(1)
    .map((clause) => clause.split(/,\s*(?:ADD|ALTER|DROP|RENAME|VALIDATE|SET)\b/)[0]);
}

// The refusals, from the runbook's "never in a single deploy (contract)" list. `note` names
// which live code the statement breaks; a rule that catches two hazards writes it as a function
// of the statement, so the note never describes a hazard the author's statement lacks.
export const rules = [
  {
    id: "drop-table",
    note: "the live deployment still reads this table",
    pattern: /\bDROP\s+TABLE\b/,
  },
  {
    id: "drop-schema",
    note: "takes every object in the schema with it",
    pattern: /\bDROP\s+SCHEMA\b/,
  },
  {
    id: "drop-type",
    note: "columns of this type, and the live code that writes them, break at once",
    pattern: /\bDROP\s+TYPE\b/,
  },
  {
    id: "drop-extension",
    note: "indexes and operators built on the extension go with it",
    pattern: /\bDROP\s+EXTENSION\b/,
  },
  {
    id: "truncate",
    note: "deletes every row, and no forward migration can put them back",
    pattern: /\bTRUNCATE\b/,
  },
  {
    // A bare `DELETE FROM t;` is a `TRUNCATE`; `DELETE ... WHERE ...` is bounded cleanup and passes.
    id: "delete-without-where",
    note: "an unbounded DELETE empties the table; add a WHERE clause",
    matches: (statement) => /\bDELETE\s+FROM\b/.test(statement) && !/\bWHERE\b/.test(statement),
  },
  {
    id: "drop-column",
    note: "the live deployment still selects and writes this column",
    pattern: /\bALTER\s+TABLE\b[\s\S]*\bDROP\s+COLUMN\b/,
  },
  {
    // `ON CONFLICT (cols)` errors without a matching unique constraint, a foreign key's `ON DELETE`
    // is application semantics, and rows written meanwhile can make re-adding impossible.
    id: "drop-constraint",
    note: "live upserts and cascade behaviour depend on it, and re-adding it can fail on rows written meanwhile",
    pattern: /\bALTER\s+TABLE\b[\s\S]*\bDROP\s+CONSTRAINT\b/,
  },
  {
    id: "rename-table",
    note: "a rename is a drop and an add at the same instant — split it across releases",
    pattern: /\bALTER\s+TABLE\b[\s\S]*\bRENAME\s+TO\b/,
  },
  {
    id: "rename-column",
    note: "a rename is a drop and an add at the same instant — split it across releases",
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\b[\s\S]*\bRENAME\s+(?:COLUMN\s+)?${IDENT}\s+TO\b`,
    ),
  },
  {
    // One pattern, two hazards: a collation change is written as a type change, and the cost is
    // the index rebuild's lock, not a row rewrite. The collation sentence is added to the note,
    // never swapped in, because `SET DATA TYPE varchar(40) COLLATE "C"` is a genuine rewrite
    // indistinguishable here from a collation-only change.
    id: "alter-column-type",
    note: (statement) =>
      "the live deployment reads and writes this column, and the ACCESS EXCLUSIVE lock this statement takes stops both until it finishes — a type change that is not binary-coercible rewrites every row inside that lock" +
      (/\bCOLLATE\b/.test(statement)
        ? ". A collation change *is* binary-coercible, so no row moves and the table keeps its files — but Postgres always rebuilds every index on the column inside that same lock, and if the type beside the COLLATE clause also changed, both costs apply. Lock *acquisition* is the other half: the statement queues behind any open transaction on the table and blocks every request arriving behind it, so the window a user feels is set by the slowest transaction in flight rather than by the rebuild. The expand list in docs/engineering/deploy-and-migrations-runbook.md carries the worked example"
        : ""),
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\b[\s\S]*\bALTER\s+(?:COLUMN\s+)?${IDENT}\s+(?:SET\s+DATA\s+)?TYPE\b`,
    ),
  },
  {
    id: "set-not-null",
    note: "existing rows may violate it, and the live deployment still writes NULL",
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\b[\s\S]*\bALTER\s+(?:COLUMN\s+)?${IDENT}\s+SET\s+NOT\s+NULL\b`,
    ),
  },
  {
    // The add-form sibling of `set-not-null`: with no default, the previous release's inserts
    // cannot name the new column and fail for the whole deploy window. A default is the
    // ordinary additive shape and does not fire.
    id: "add-column-not-null",
    note: "the live deployment's inserts cannot name a column that did not exist yet, and with no default every one of them fails until the new build is serving",
    matches: (statement) =>
      /\bALTER\s+TABLE\b/.test(statement) &&
      addColumnClauses(statement).some(
        (clause) => /\bNOT\s+NULL\b/.test(clause) && !/\bDEFAULT\b/.test(clause),
      ),
  },
  {
    id: "drop-default",
    note: "inserts from the live deployment that omit the column start failing",
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\b[\s\S]*\bALTER\s+(?:COLUMN\s+)?${IDENT}\s+DROP\s+DEFAULT\b`,
    ),
  },
  {
    // `ALTER TYPE ... RENAME` in every form (the type, a value, an attribute).
    // Its additive sibling `ALTER TYPE ... ADD VALUE` is safe and must pass.
    id: "rename-type",
    note: "the live deployment reads and writes the old name",
    pattern: /\bALTER\s+TYPE\b[\s\S]*\bRENAME\b/,
  },
];

const ruleIds = new Set(rules.map((rule) => rule.id));

function ruleMatches(rule, statement) {
  return rule.matches ? rule.matches(statement) : rule.pattern.test(statement);
}

/** The sentence this rule prints for this statement: a function note reads the statement. */
export function noteFor(rule, statement) {
  return typeof rule.note === "function" ? rule.note(statement) : rule.note;
}

/**
 * One pass over the file. Both output strings are the same length as the source and keep its
 * line breaks, so an offset into either is a real line number.
 *
 * - `masked` is what the rules match: comments and string-literal contents blanked, and
 *   quoted-identifier contents replaced by a run of `i` (blanking them would make a column
 *   rename look like a table rename; keeping them would let `"drop column"` spoof a keyword).
 * - `code` is what an acknowledgement's target matches and the failure quotes: identifiers
 *   left readable, so a marker cannot name something in a comment above the statement.
 * - `lineComments` holds the offset of every `--` that genuinely opened a line comment.
 * - `terminators` holds every `;` outside a comment or literal.
 *
 * A dollar-quoted body (`DO $$ ... $$`) is code, since DDL can live inside one; a `$$` string
 * value containing DROP would be a false positive.
 *
 * @returns {{ masked: string, code: string, lineComments: number[], terminators: number[] }}
 */
export function maskSql(sql) {
  const masked = [];
  const code = [];
  const lineComments = [];
  const terminators = [];
  let index = 0;

  // Three ways to consume one character, all length- and newline-preserving: verbatim,
  // blanked from both outputs, or blanked from `masked` only (quoted identifiers).
  const keep = () => {
    masked.push(sql[index]);
    code.push(sql[index]);
    index += 1;
  };
  const blankOne = () => {
    const filler = sql[index] === "\n" ? "\n" : " ";
    masked.push(filler);
    code.push(filler);
    index += 1;
  };
  const fillIdentifier = () => {
    masked.push(sql[index] === "\n" ? "\n" : "i");
    code.push(sql[index]);
    index += 1;
  };

  while (index < sql.length) {
    if (sql.startsWith("--", index)) {
      lineComments.push(index);
      while (index < sql.length && sql[index] !== "\n") blankOne();
      continue;
    }
    if (sql.startsWith("/*", index)) {
      let depth = 0;
      while (index < sql.length) {
        if (sql.startsWith("/*", index)) {
          depth += 1;
          blankOne();
          blankOne();
          continue;
        }
        if (sql.startsWith("*/", index)) {
          depth -= 1;
          blankOne();
          blankOne();
          if (depth === 0) break;
          continue;
        }
        blankOne();
      }
      continue;
    }
    if (sql[index] === "'") {
      keep();
      while (index < sql.length) {
        if (sql[index] === "'" && sql[index + 1] === "'") {
          blankOne();
          blankOne();
          continue;
        }
        if (sql[index] === "'") {
          keep();
          break;
        }
        blankOne();
      }
      continue;
    }
    if (sql[index] === '"') {
      keep();
      while (index < sql.length) {
        if (sql[index] === '"' && sql[index + 1] === '"') {
          fillIdentifier();
          fillIdentifier();
          continue;
        }
        if (sql[index] === '"') {
          keep();
          break;
        }
        fillIdentifier();
      }
      continue;
    }
    if (sql[index] === ";") {
      terminators.push(index);
      keep();
      continue;
    }
    keep();
  }

  return { masked: masked.join(""), code: code.join(""), lineComments, terminators };
}

const lineAt = (sql, index) => sql.slice(0, index).split("\n").length;

/** The file's statements: code text, masked-and-normalized text, and the line of the first real character. */
export function splitStatements(sql) {
  const { masked, code, terminators } = maskSql(sql);
  const statements = [];
  let start = 0;
  for (const end of [...terminators, sql.length]) {
    const maskedChunk = masked.slice(start, end);
    if (maskedChunk.trim()) {
      const offset = maskedChunk.length - maskedChunk.trimStart().length;
      statements.push({
        code: code.slice(start, end).trim(),
        masked: maskedChunk.replace(/\s+/g, " ").trim().toUpperCase(),
        line: lineAt(sql, start + offset),
      });
    }
    start = end + 1;
  }
  return statements;
}

/**
 * The acknowledgement marker, unreachable by ordinary prose:
 *
 *   -- diveday:allow-destructive <rule-id> <table>.<column>: <why it is safe>
 *
 * The sentinel is a namespaced token; it must open a line comment the masker saw as one; the
 * rule id must be known; every part of the target must appear in the statement's own code; the
 * reason must carry real characters; and a marker that excuses nothing is itself a failure.
 * A line opening with the sentinel that breaks the grammar is reported as malformed, not ignored.
 */
const ACKNOWLEDGEMENT_LINE = new RegExp(
  String.raw`^--\s*${ACKNOWLEDGEMENT}\s+([a-z][a-z0-9-]*)\s+([^\s:]+)\s*:\s*(\S.*)$`,
);

export function parseAcknowledgements(sql) {
  // The `--` has to be one the masker entered a comment on, not one inside a multi-line string literal.
  const commentStarts = new Set(maskSql(sql).lineComments);
  const acknowledgements = [];
  let lineStart = 0;

  sql.split("\n").forEach((raw, offset) => {
    const at = offset + 1;
    const indent = raw.length - raw.trimStart().length;
    const commentAt = lineStart + indent;
    lineStart += raw.length + 1;

    const line = raw.trim();
    if (!line.includes(ACKNOWLEDGEMENT)) return;
    if (!commentStarts.has(commentAt)) return;
    if (!new RegExp(String.raw`^--\s*${ACKNOWLEDGEMENT}\b`).test(line)) return;

    const parsed = ACKNOWLEDGEMENT_LINE.exec(line);
    if (!parsed) {
      acknowledgements.push({
        line: at,
        error: `malformed acknowledgement — write \`-- ${ACKNOWLEDGEMENT} <rule-id> <table>.<column>: <why it is safe>\``,
      });
      return;
    }
    const [, ruleId, target, reason] = parsed;
    if (!ruleIds.has(ruleId)) {
      acknowledgements.push({
        line: at,
        error: `acknowledgement names unknown rule "${ruleId}" — known rules: ${[...ruleIds].join(", ")}`,
      });
      return;
    }
    if (reason.trim().length < MINIMUM_REASON_LENGTH) {
      acknowledgements.push({
        line: at,
        error: `acknowledgement for "${ruleId} ${target}" needs at least ${MINIMUM_REASON_LENGTH} characters saying why the live deployment survives it`,
      });
      return;
    }
    acknowledgements.push({ line: at, ruleId, target, reason: reason.trim() });
  });

  return acknowledgements;
}

const escapeForRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every part of `people.full_name` appears in the statement's own code, so a marker cannot satisfy itself from the comment above. */
function coversStatement(acknowledgement, statementCode) {
  const parts = acknowledgement.target
    .split(".")
    .map((part) => part.replace(/"/g, "").trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) =>
    new RegExp(`(^|[^A-Za-z0-9_])${escapeForRegExp(part)}([^A-Za-z0-9_]|$)`, "i").test(
      statementCode,
    ),
  );
}

const excerpt = (text) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 89)}…` : flat;
};

/** Where the Drizzle schema lives, in every release. */
const SCHEMA_DIR = "src/db/schema";

/**
 * The Drizzle property a schema source declares for `table.column`, or `null`: text-level, from
 * `pgTable("<table>"` to the next `pgTable(`, matching `<property>: <builder>("<column>"`. A
 * column built by a helper that hides the name is not resolved.
 *
 * @param {string} source every schema file of one release, concatenated
 * @param {string} table
 * @param {string} column
 * @returns {string | null}
 */
export function declaredProperty(source, table, column) {
  const start = source.search(new RegExp(String.raw`pgTable\(\s*"${escapeForRegExp(table)}"\s*,`));
  if (start === -1) return null;
  const rest = source.slice(start + "pgTable(".length);
  const next = rest.search(/pgTable\(/);
  const block = next === -1 ? rest : rest.slice(0, next);
  const declared = new RegExp(
    String.raw`([A-Za-z_$][\w$]*)\s*:\s*[\w$.]+\(\s*"${escapeForRegExp(column)}"\s*[,)]`,
  ).exec(block);
  return declared ? declared[1] : null;
}

/**
 * Every `.ts` file under `src/db/schema/` at `commit`, concatenated, read from the object
 * store (nothing checked out). `null` when git cannot say.
 *
 * @returns {string | null}
 */
export function schemaSourceAt(commit, run = runGit) {
  const listed = run(["ls-tree", "-r", "--name-only", commit, "--", SCHEMA_DIR]);
  if (!listed.ok) return null;
  const files = listed.out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".ts"))
    .sort();
  const sources = [];
  for (const file of files) {
    const shown = run(["show", `${commit}:${file}`]);
    if (!shown.ok) return null;
    sources.push(shown.out);
  }
  return sources.join("\n");
}

/**
 * The second question a `drop-column` marker must answer: does a release serving while this
 * migration runs still declare the column? A declared column is named by every whole-row
 * `select()`, `returning()` and relational query, so the drop belongs in the release after the
 * one that stopped declaring it. `schemas` is one `{ label, source }` per release: the previous
 * (from git) and this branch (from disk).
 */
function liveDeclarations(acknowledgement, allSchemas, pilotHasRealDivers) {
  if (acknowledgement.ruleId !== "drop-column") return [];
  const schemas = pilotHasRealDivers
    ? allSchemas
    : allSchemas.filter(({ label }) => label === "this branch");
  const parts = acknowledgement.target
    .split(".")
    .map((part) => part.replace(/"/g, "").trim())
    .filter(Boolean);
  if (parts.length < 2) return [];
  const [table, column] = parts.slice(-2);
  return schemas.flatMap(({ label, source }) => {
    const property = declaredProperty(source, table, column);
    if (!property) return [];
    return [
      {
        line: acknowledgement.line,
        message: `drop-column ${table}.${column}: the ${label} still declares it as ${table}.${property} in ${SCHEMA_DIR}/, so its whole-row selects and returning() name the column and fail while this migration's deploy is in flight — remove the declaration in one release and drop the column in the next (no marker reason excuses this)`,
      },
    ];
  });
}

/**
 * One migration's problems: unacknowledged destructive statements, malformed or
 * unknown acknowledgements, acknowledgements that excuse nothing, and
 * `drop-column` acknowledgements for a column a serving release still declares.
 *
 * @param {string} sql
 * @param {{ schemas?: Array<{ label: string, source: string }>, pilotHasRealDivers?: boolean }} [options]
 * @returns {Array<{ line: number, message: string }>}
 */
export function auditMigration(
  sql,
  { schemas = [], pilotHasRealDivers = PILOT_HAS_REAL_DIVERS } = {},
) {
  const acknowledgements = parseAcknowledgements(sql);
  const problems = acknowledgements
    .filter((item) => item.error)
    .map((item) => ({ line: item.line, message: item.error }));
  const spent = new Set();

  for (const statement of splitStatements(sql)) {
    // All matching rules, not the first: each hazard in one `ALTER TABLE` needs its own consent.
    for (const rule of rules.filter((candidate) => ruleMatches(candidate, statement.masked))) {
      const index = acknowledgements.findIndex(
        (item) => !item.error && item.ruleId === rule.id && coversStatement(item, statement.code),
      );
      if (index === -1) {
        problems.push({
          line: statement.line,
          message: `${rule.id}: ${noteFor(rule, statement.masked)} — ${excerpt(statement.code)}`,
        });
      } else {
        spent.add(index);
      }
    }
  }

  for (const item of acknowledgements) {
    if (!item.error) problems.push(...liveDeclarations(item, schemas, pilotHasRealDivers));
  }

  acknowledgements.forEach((item, index) => {
    if (item.error || spent.has(index)) return;
    problems.push({
      line: item.line,
      message: `acknowledgement "${item.ruleId} ${item.target}" excuses no statement in this migration — remove it or fix the target`,
    });
  });

  return problems.sort((left, right) => left.line - right.line);
}

/**
 * The previous release's migration folders, read out of git by
 * `scripts/previous-release-migrations.mjs`, the same answer the real-Postgres suite uses.
 * An unresolvable base is not a hard failure: this guard runs in shallow checkouts (CI's
 * `repo-safeguards`, the Vercel build), and the `GRANDFATHERED_THROUGH` watermark needs no
 * history and audits more, not less.
 *
 * @returns {{ folders: string[] | null, how: string, commit?: string }}
 */
export function gitBaseFolders(run) {
  const base = resolveBaseCommit(run);
  if (!base.ok) return { folders: null, how: "no reachable git history" };
  const listed = migrationPathsAt(base.commit, run);
  if (!listed.ok) return { folders: null, how: "git could not read the base tree" };
  return {
    folders: listed.paths.map((file) => path.basename(path.dirname(file))),
    how: base.how,
    commit: base.commit,
  };
}

/** Which migrations get audited: those on disk the previous release did not carry that also postdate the watermark. */
export function foldersToAudit(onDisk, { gitBaseFolders: base, watermark }) {
  const shipped = new Set(base ?? []);
  return [...onDisk].filter((folder) => !shipped.has(folder) && folder > watermark).sort();
}

async function migrationFoldersOnDisk() {
  let entries;
  try {
    entries = await readdir(path.join(ROOT, MIGRATIONS_DIR), { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const folders = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      await readFile(path.join(ROOT, MIGRATIONS_DIR, entry.name, "migration.sql"), "utf8");
      folders.push(entry.name);
    } catch {
      // A folder with no migration.sql is not a migration drizzle would apply.
    }
  }
  return folders;
}

/** The schemas a `drop-column` marker is checked against: the previous release's when git can reach it, and this branch's always. */
async function releaseSchemas(commit) {
  const schemas = [];
  if (commit) {
    const previous = schemaSourceAt(commit);
    if (previous !== null) schemas.push({ label: "previous release", source: previous });
  }
  let entries = [];
  try {
    entries = await readdir(path.join(ROOT, SCHEMA_DIR), { recursive: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const files = entries.filter((entry) => String(entry).endsWith(".ts")).sort();
  const sources = [];
  for (const file of files) sources.push(await readFile(path.join(ROOT, SCHEMA_DIR, file), "utf8"));
  schemas.push({ label: "this branch", source: sources.join("\n") });
  return schemas;
}

async function main() {
  const onDisk = await migrationFoldersOnDisk();
  const base = gitBaseFolders();
  const audited = foldersToAudit(onDisk, {
    gitBaseFolders: base.folders,
    watermark: GRANDFATHERED_THROUGH,
  });

  const schemas = await releaseSchemas(base.commit);
  const violations = [];
  for (const folder of audited) {
    const file = path.join(MIGRATIONS_DIR, folder, "migration.sql");
    const sql = await readFile(path.join(ROOT, file), "utf8");
    for (const problem of auditMigration(sql, { schemas })) {
      violations.push(`${file}:${problem.line}: ${problem.message}`);
    }
  }

  if (violations.length > 0) {
    console.error(
      `Destructive migration statements:\n${violations.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      "Migrations run inside the Vercel production build, against the schema the *previous* release's code is still serving from, and there are no down migrations. Split the change across releases using the expand/contract recipe in docs/engineering/deploy-and-migrations-runbook.md. When a statement genuinely cannot break the live deployment, say so in the migration SQL itself, on its own comment line:",
    );
    console.error(
      `  -- ${ACKNOWLEDGEMENT} <rule-id> <table>.<column>: why the live deployment survives it`,
    );
    process.exit(1);
  }

  const scope = base.folders ? `base ${base.how}` : `${base.how}; after ${GRANDFATHERED_THROUGH}`;
  console.log(
    audited.length === 0
      ? `migrations: no migrations newer than the previous release (${scope})`
      : `migrations: ${audited.length} new ${audited.length === 1 ? "migration carries" : "migrations carry"} no unacknowledged destructive DDL (${scope})`,
  );
}

if (import.meta.main) await main();
