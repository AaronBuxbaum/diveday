/** The spreadsheet formula guard the CSV export adds and every import removes; browser-safe. */

const FULL_WIDTH_SIGNS: Record<string, string> = {
  "\uff1d": "=",
  "\uff20": "@",
  "\uff0b": "+",
  "\uff0d": "-",
};

/**
 * Whether a diver-authored string would execute as a formula. A leading `+` or `-` counts only
 * beyond digits and phone punctuation, so an E.164 number survives; blanks and full-width signs are
 * read as OWASP's bypass set reads them.
 */
export function opensAsFormula(text: string): boolean {
  if (/^[=@\t\r]/.test(text)) return true;
  const lead = text.replace(/^\s+/, "");
  const sign = FULL_WIDTH_SIGNS[lead.charAt(0)] ?? lead.charAt(0);
  const head = sign + lead.slice(1);
  if (/^[=@]/.test(head)) return true;
  return /^[+-]/.test(head) && !/^[+-][\d\s()./-]*$/.test(head);
}

/** Removes the export's leading "'" only before text that would open as a formula, so "'Tis" stays. */
export function unguardFormula(value: string): string {
  return value.startsWith("'") && opensAsFormula(value.slice(1)) ? value.slice(1) : value;
}
