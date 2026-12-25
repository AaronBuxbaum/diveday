"use client";

import { useEffect } from "react";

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
