import { Fragment, type ReactNode } from "react";

export function byPlace<T>(
  items: readonly T[],
  render: (item: T, place: number) => ReactNode,
): ReactNode[] {
  return items.map((item, place) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the one owner of a key by place; callers' items have no identity but their place
    <Fragment key={place}>{render(item, place)}</Fragment>
  ));
}

export function placeholders(count: number, render: (place: number) => ReactNode): ReactNode[] {
  return byPlace(
    Array.from({ length: count }, (_, place) => place),
    (place) => render(place),
  );
}
