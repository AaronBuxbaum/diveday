/**
 * Classify failures from the public-route existence lookup (ADR 20260912-the-public-namespace-refuses-at-the-edge): SQLSTATE class 22 alone is caller data; everything else alarms.
 * Assumes `publicRouteLookup` uses constant parameterized statements; re-check when its readers change. Logs only a validated code or `unknown`.
 */

const SQLSTATE = /^[0-9A-Z]{5}$/;

const ERRNO = /^[A-Z][A-Z0-9_]{1,31}$/;

const CALLER_DATA_CLASS = "22";

/** Wrappers may form a cycle. */
const MAX_CAUSE_HOPS = 5;

export interface DatabaseFailure {
  readonly alarming: boolean;
  /** Never free text. */
  readonly code: string;
}

export function classifyDatabaseFailure(error: unknown): DatabaseFailure {
  const code = driverCode(error);
  if (code === null) return { alarming: true, code: "unknown" };
  if (SQLSTATE.test(code)) {
    return { alarming: code.slice(0, 2) !== CALLER_DATA_CLASS, code };
  }
  return { alarming: true, code: ERRNO.test(code) ? code : "unknown" };
}

function driverCode(error: unknown): string | null {
  let current = error;
  for (let hop = 0; hop < MAX_CAUSE_HOPS; hop += 1) {
    if (typeof current !== "object" || current === null) return null;
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}
