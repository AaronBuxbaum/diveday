export type NonEmptyList<T> = [T, ...T[]];

export function mapNonEmpty<T, U>(
  [first, ...rest]: Readonly<NonEmptyList<T>>,
  to: (item: T, index: number) => U,
): NonEmptyList<U> {
  return [to(first, 0), ...rest.map((item, index) => to(item, index + 1))];
}
