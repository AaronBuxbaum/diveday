"use client";

import { useEffect } from "react";

export function useReportedNotice(
  report: ((notice: string | null) => void) | undefined,
  notice: string | null,
): void {
  useEffect(() => {
    report?.(notice);
    return () => report?.(null);
  }, [notice, report]);
}
