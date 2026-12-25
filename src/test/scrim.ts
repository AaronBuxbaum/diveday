import { instance } from "@/test/narrow";

/** The backdrop a press outside a dialog lands on. */
export const scrimOf = (dialog: HTMLElement): HTMLElement =>
  instance(dialog.parentElement?.querySelector(":scope > button[aria-hidden]"), HTMLElement);
