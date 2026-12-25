"use client";

import { useEffect } from "react";

/** Hands each server render of `page` to `keep`, which can ask whether a newer one has replaced it. */
export function useKeptOnDevice<T>(
  page: T,
  keep: (page: T, replaced: () => boolean) => Promise<void>,
): void {
  useEffect(() => {
    let replaced = false;
    void keep(page, () => replaced);
    return () => {
      replaced = true;
    };
  }, [page, keep]);
}
