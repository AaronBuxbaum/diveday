import type { ToneName } from "./tone";
/**
 * Drawn status marks, always decorative; each shape is distinct in monochrome
 * (ADR 20260827-the-departure-is-two-working-surfaces).
 */
export type StatusMarkVariant =
  | Extract<ToneName, "success" | "warning" | "danger">
  | "checked"
  | "unchecked"
  /** A hollow ring: a job not done yet, on a row whose kind is quiet. */
  | "pending";

const sizeClass = {
  sm: "size-4",
  md: "size-5",
  lg: "size-6",
} as const;

/**
 * One line of the surrounding text tall, at the line's top, the mark centred in it: Preflight makes
 * every `svg` block, so a bare mark before its words takes a line of its own.
 */
export const INLINE_LINE_BOX = "inline-flex h-lh items-center align-top";

export function StatusMark({
  variant,
  size = "sm",
  inline = false,
  className = "",
}: {
  variant: StatusMarkVariant;
  size?: keyof typeof sizeClass;
  inline?: boolean;
  className?: string;
}) {
  const mark = drawMark(variant, `${sizeClass[size]} shrink-0 ${className}`.trim());
  return inline ? <span className={INLINE_LINE_BOX}>{mark}</span> : mark;
}

/**
 * The mark as a row's first column: a block holding the inline line box, so the row gets a real
 * first baseline (flex would synthesize one from the svg's foot).
 */
export function StatusMarkColumn(props: Omit<Parameters<typeof StatusMark>[0], "inline">) {
  return (
    <span className="shrink-0">
      <StatusMark {...props} inline />
    </span>
  );
}

function drawMark(variant: StatusMarkVariant, classes: string) {
  if (variant === "success" || variant === "checked") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={classes}
      >
        {variant === "success" ? (
          <circle cx="12" cy="12" r="8.75" />
        ) : (
          <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
        )}
        <path d="m7.5 12.1 3 3 6-6.3" />
      </svg>
    );
  }

  if (variant === "pending") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={classes}
      >
        <circle cx="12" cy="12" r="8.75" />
      </svg>
    );
  }

  if (variant === "unchecked") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={classes}
      >
        <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      </svg>
    );
  }

  if (variant === "danger") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={classes}
      >
        <circle cx="12" cy="12" r="8.75" />
        <path d="m8.5 8.5 7 7M15.5 8.5l-7 7" />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={classes}
    >
      <path d="m12 3.75 8.7 15.5a1 1 0 0 1-.87 1.5H4.17a1 1 0 0 1-.87-1.5L12 3.75Z" />
      <path d="M12 9v4.75" />
      <circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}
