type Complete<Union, List extends readonly unknown[]> = [Exclude<Union, List[number]>] extends [
  never,
]
  ? unknown
  : { readonly missing: Exclude<Union, List[number]> };

/** A list naming every member of `Union`: a new member fails `tsc` at the list, not silently last. */
export function everyMember<Union>() {
  return <const List extends readonly Union[]>(list: List & Complete<Union, List>): List => list;
}
