import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/** False in server HTML and until React owns the page, true after. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}
