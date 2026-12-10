import { useCallback, useEffect, useState } from "react";

export function useGraceWindow(ms: number): { open: boolean; close: () => void } {
  const [open, setOpen] = useState(true);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    const timer = setTimeout(close, ms);
    return () => clearTimeout(timer);
  }, [ms, close]);
  return { open, close };
}
