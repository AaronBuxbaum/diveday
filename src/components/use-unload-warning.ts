"use client";

import { useEffect } from "react";

/** While `unsaved`, closing or reloading the tab asks first. A link inside the app never fires it. */
export function useUnloadWarning(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      // Chrome only shows its native prompt when returnValue is set.
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
}
