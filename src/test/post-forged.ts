/** Call a server action as the wire can: with arguments nothing has checked against its types. */
export async function postForged(
  action: (...args: never[]) => unknown,
  ...args: unknown[]
): Promise<unknown> {
  return Reflect.apply(action, undefined, args);
}
