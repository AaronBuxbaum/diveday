type Class<T> = abstract new (...args: never[]) => T;

function named(value: unknown): string {
  if (value === null || typeof value !== "object") return String(value);
  return value.constructor?.name ?? "an object with no class";
}

export function instance<T>(value: unknown, type: Class<T>): T {
  if (value instanceof type) return value;
  throw new Error(`expected a ${type.name}, found ${named(value)}`);
}

export function instances<T>(values: Iterable<unknown>, type: Class<T>): T[] {
  return Array.from(values, (value) => instance(value, type));
}

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  throw new Error(`expected text, found ${named(value)}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  throw new Error(`expected an object, found ${named(value)}`);
}
