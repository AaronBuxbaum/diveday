import { Children, type ReactNode } from "react";

export function byPlace<T>(
  items: readonly T[],
  render: (item: T, place: number) => ReactNode,
): ReactNode[] {
  return Children.toArray(items.map((item, place) => render(item, place)));
}

export function placeholders(count: number, render: (place: number) => ReactNode): ReactNode[] {
  return byPlace(
    Array.from({ length: count }, (_, place) => place),
    (place) => render(place),
  );
}
