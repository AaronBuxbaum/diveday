export function mustExist<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`Expected ${what}, found nothing`);
  return value;
}

export function mustSucceed(done: boolean, what: string): void {
  if (!done) throw new Error(`Expected ${what}, and it did not`);
}

export function orNull<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}

export function firstRow<T>(rows: readonly T[], what: string): T {
  return mustExist(rows[0], what);
}
