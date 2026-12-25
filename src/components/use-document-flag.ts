"use client";

import { useEffect } from "react";

/** Holds an empty `data-` attribute on `<html>` while `on`, for a reader outside React. */
export function useDocumentFlag(name: string, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    document.documentElement.dataset[name] = "";
    return () => {
      delete document.documentElement.dataset[name];
    };
  }, [name, on]);
}
