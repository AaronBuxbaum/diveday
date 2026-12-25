"use client";

import { useEffect } from "react";

export function useDocumentFlag(name: string, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    document.documentElement.dataset[name] = "";
    return () => {
      delete document.documentElement.dataset[name];
    };
  }, [name, on]);
}
