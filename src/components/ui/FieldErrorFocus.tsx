"use client";

import { useEffect } from "react";
import { EDITOR_REVEAL_EVENT } from "./reveal-event";

const HIGHLIGHT_CLASSES = ["ring-2", "ring-danger", "rounded-lg"];
const HIGHLIGHT_MS = 3_000;

/**
 * Puts the cursor on the refused field: scrolls, focuses and rings `field` (an element id) or the
 * first `[aria-invalid="true"]` in `scope`. `key` it on the submission so a repeat refusal re-fires.
 */
export function FieldErrorFocus({ field, scope }: { field?: string; scope?: string }) {
  useEffect(() => {
    const root = scope ? document.getElementById(scope) : document;
    if (!root) return;
    const el = field ? document.getElementById(field) : root.querySelector('[aria-invalid="true"]');
    if (!(el instanceof HTMLElement)) return;

    // A folded phone section opens before the scroll lands.
    el.dispatchEvent(new Event(EDITOR_REVEAL_EVENT, { bubbles: true }));
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    // A hidden field's container needs a programmatic tab stop to carry the ring.
    if (!el.hasAttribute("tabindex") && !FOCUSABLE.has(el.tagName)) {
      el.setAttribute("tabindex", "-1");
    }
    el.focus({ preventScroll: true });
    el.classList.add(...HIGHLIGHT_CLASSES);
    const timeout = setTimeout(() => el.classList.remove(...HIGHLIGHT_CLASSES), HIGHLIGHT_MS);
    return () => clearTimeout(timeout);
  }, [field, scope]);

  return null;
}

const FOCUSABLE = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A"]);
