/** The close's measure. */
export type ClosingCtaMeasure = "shell" | "column";

const CLOSING_CTA_MEASURE: Record<ClosingCtaMeasure, string> = {
  shell: "max-w-7xl",
  column: "max-w-4xl",
};

/** The close's inner box. */
export function closingCtaBoxClass(measure: ClosingCtaMeasure): string {
  return `mx-auto w-full ${CLOSING_CTA_MEASURE[measure]} px-6 py-20 lg:py-24`;
}
