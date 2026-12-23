type Key<T> = keyof T & string;
type Entry<T> = { [K in Key<T>]: [K, T[K]] }[Key<T>];

export function keysOf<T extends object>(record: T): Key<T>[];
export function keysOf(record: object): string[] {
  return Object.keys(record);
}

export function entriesOf<T extends object>(record: T): Entry<T>[];
export function entriesOf(record: object): [string, unknown][] {
  return Object.entries(record);
}

export function recordFrom<K extends string, V>(
  keys: readonly K[],
  valueFor: (key: K) => V,
): Record<K, V>;
export function recordFrom(
  keys: readonly string[],
  valueFor: (key: string) => unknown,
): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, valueFor(key)]));
}
