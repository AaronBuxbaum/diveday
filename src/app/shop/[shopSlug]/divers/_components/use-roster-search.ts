"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { useDebouncedCall } from "@/components/use-debounced-call";
import type { DiverFilter, DiverSort } from "@/features/people/divers";

/**
 * **The roster's search box and the URL it drives.** Typing debounces into `?q=`; every other way
 * out of the list drops a keystroke that has not reached the URL yet, because one landing 250ms
 * later would replace the page just turned to, or the record just opened, with the list just left.
 */
export function useRosterSearch(query: string, filter: DiverFilter, sort: DiverSort) {
  const router = useRouter();
  const pathname = usePathname();
  const { call, cancel: cancelCall } = useDebouncedCall(250);
  const [typed, setTyped] = useState(query);
  const [pending, setPending] = useState(false);
  // Keep the input in sync when navigation (back/forward, a view chip) changes the query underneath
  // us — but never while the user is mid-debounce: the render that lands here can be the *previous*
  // search's, and syncing to it would resurrect text the user just cleared.
  const [seenQuery, setSeenQuery] = useState(query);
  if (query !== seenQuery) {
    setSeenQuery(query);
    if (!pending) setTyped(query);
  }

  // One place builds every roster URL, so search, a view chip, and the pager all
  // carry both the text query and the active filter (never dropping one).
  const hrefFor = (nextQuery: string, nextFilter: DiverFilter) => {
    const params = new URLSearchParams();
    if (nextQuery.trim()) params.set("q", nextQuery.trim());
    if (nextFilter !== "all") params.set("filter", nextFilter);
    if (sort !== "name") params.set("sort", sort);
    return params.size ? `${pathname}?${params}` : pathname;
  };

  /** Drop any keystroke that has not reached the URL yet. */
  const cancelPending = useCallback(() => {
    cancelCall();
    setPending(false);
  }, [cancelCall]);

  const commit = (value: string) => router.replace(hrefFor(value, filter), { scroll: false });

  const search = (value: string) => {
    setTyped(value);
    setPending(true);
    call(() => {
      // Cleared before the replace so the navigation this triggers is free to
      // sync the input again.
      setPending(false);
      commit(value);
    });
  };

  const searchNow = () => {
    cancelPending();
    commit(typed);
  };

  return { typed, search, searchNow, cancelPending, hrefFor, open: router.push };
}
