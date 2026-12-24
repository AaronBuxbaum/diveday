export function mustExist<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`Expected ${what}, found nothing`);
  return value;
}

export function orNull<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}

export function firstRow<T>(rows: readonly T[], what: string): T {
  return mustExist(rows[0], what);
}
