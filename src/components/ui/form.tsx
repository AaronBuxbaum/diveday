import {
  Children,
  type ComponentPropsWithoutRef,
  type ComponentPropsWithRef,
  cloneElement,
  type ElementType,
  isValidElement,
  type Key,
  type ReactNode,
  useId,
} from "react";
import { ErrorToast, Toast } from "@/components/Toast";
import { StatusInView } from "@/components/ui/StatusInView";
import { type NoticeTone, noticeRole } from "@/components/ui/tone";
import { DateInput } from "./DateInput";
import { ForgivingInput } from "./ForgivingInput";
import { StatusMark } from "./StatusMark";
import { StickyActionsInset } from "./StickyActionsInset";
import { toneMark } from "./tone";

/**
 * Canonical form primitives: `FieldGrid` gives each field a caption row and a control row and
 * `Field` subgrids onto them, so controls line up however captions wrap (docs/design/forms-and-controls.md).
 */

/** Every text control is 48px (`docs/engineering/code-notes/components-ui-form.md`, "controlSize"). */
const controlSize = "min-h-12 py-2.5";

/** A placeholder longer than its box ends in "…" rather than mid-word; typed text still scrolls. */
const controlBody =
  "w-full rounded-lg border border-border-strong bg-surface px-3 text-base font-normal transition-colors placeholder-shown:text-ellipsis focus:border-primary";

export const controlClass = `${controlSize} ${controlBody}`;

/** Each `rows` as a minimum height, spelled per count so Tailwind sees every class. */
const textareaMinHeight = {
  2: "min-h-[calc(2lh+1.125rem)]",
  3: "min-h-[calc(3lh+1.125rem)]",
  4: "min-h-[calc(4lh+1.125rem)]",
  6: "min-h-[calc(6lh+1.125rem)]",
  8: "min-h-[calc(8lh+1.125rem)]",
  14: "min-h-[calc(14lh+1.125rem)]",
} as const;

export type TextareaRows = keyof typeof textareaMinHeight;

/** `docs/engineering/code-notes/components-ui-form.md`, "textareaClassFor". */
export function textareaClassFor(rows: TextareaRows): string {
  return `py-2 ${controlBody} field-sizing-content contain-inline-size ${textareaMinHeight[rows]} max-h-[60svh]`;
}

/** Search input with a required accessible name (ADR 20260827-clearwater-surface-language). */

export function DateField({
  type = "date",
  className = "",
  wrapperClassName = "",
  ...input
}: {
  type?: TemporalType;
  className?: string;
  wrapperClassName?: string;
} & Omit<ComponentPropsWithRef<"input">, "type" | "className" | "size">) {
  return (
    <div className={`relative ${wrapperClassName}`.trim()}>
      <DateInput
        {...input}
        type={type}
        className={`peer ${controlClass} pe-9 data-[fallback]:pe-3 [&::-webkit-calendar-picker-indicator]:opacity-0 ${className}`.trim()}
      />
      {/* Inert decoration; gone where the browser drew a text box (`data-fallback`), which no picker opens. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted peer-data-[fallback]:hidden"
      >
        {type === "time" ? (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </>
        ) : (
          <>
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M8 3v4M16 3v4M3 11h18" />
          </>
        )}
      </svg>
    </div>
  );
}

export type TemporalType = "date" | "month" | "time" | "datetime-local";

/** A bordered fieldset's legend: `-ms-1` pulls back the notch padding so its words start on the fields' edge. */
export const legendClass = "-ms-1 px-1";

const columnClass = {
  1: "",
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
} as const;

export type FieldGridColumns = keyof typeof columnClass;

/** `FieldGrid`'s column gutter, for a block that shares a form's columns without being one. */
const FIELD_GRID_COLUMN_GAP = "gap-x-4";

/**
 * Grid wrapper for a row of `Field`s, each two rows tall. The gutter is only this component's:
 * `form.test.tsx` refuses a `gap-x-*` in `className`.
 */
export function FieldGrid({
  columns = 1,
  className = "",
  as = "div",
  children,
  ...rest
}: {
  columns?: FieldGridColumns;
  className?: string;
  as?: "div" | "form" | "fieldset";
  children: ReactNode;
} & Omit<ComponentPropsWithoutRef<"form">, "className" | "children">) {
  // Inside, the tag is a union, and JSX would intersect the three elements' attributes.
  const Tag = as as ElementType;
  return (
    <Tag
      className={`grid grid-cols-1 ${FIELD_GRID_COLUMN_GAP} gap-y-4 ${columnClass[columns]} ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
}

type ControlProps = {
  id?: string;
  name?: string;
  required?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
};

/** `useId()` made unique against PPR's counter restart (`docs/engineering/code-notes/components-ui-form.md`, "scopedFieldId"). */
function scopedFieldId(autoId: string, name: string | undefined): string {
  if (!name) return autoId;
  // Ids may not contain whitespace; a `name` may.
  return `${autoId}-${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

const CONTROL_TAGS = new Set(["input", "select", "textarea"]);

/** A labelled control (`docs/engineering/code-notes/components-ui-form.md`, "Field"). */
export function Field({
  label,
  hint,
  aside,
  description,
  error,
  htmlFor,
  group = false,
  required = false,
  markRequired = true,
  className = "",
  children,
}: {
  label: ReactNode;
  /** Default true; false only where every field in the form is required, never to hide one among optional ones. */
  markRequired?: boolean;
  hint?: ReactNode;
  /**
   * Beside the caption but outside the `<label>`, which names the control and forwards clicks. The
   * wrapping fallback nests it anyway, so pass `aside` with a native control.
   */
  aside?: ReactNode;
  description?: ReactNode;
  /** Why this field was refused: rendered as an alert under the control and wired as `aria-invalid`. */
  error?: ReactNode;
  htmlFor?: string;
  /**
   * The body is a group of self-labelling controls: the caption names it by id (`role="group"`)
   * and wraps nothing, keeping a `FieldGrid` row's caption line a `<legend>` cannot.
   */
  group?: boolean;
  /** A required `group` gets the `*`; a group has no one control to read `required` off. */
  required?: boolean;
  className?: string;
  children: ReactNode;
}) {
  // A native control tag, not any element: an id cloned onto a wrapper points the label nowhere.
  // `ForgivingInput` and `DateField` forward `id`, `required` and aria props, so they count.
  const isControl =
    isValidElement<ControlProps>(children) &&
    ((typeof children.type === "string" && CONTROL_TAGS.has(children.type)) ||
      children.type === ForgivingInput ||
      children.type === DateField);
  const fieldId = scopedFieldId(useId(), isControl ? children.props.name : undefined);
  const descriptionId = description ? `${fieldId}-description` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const controlId = htmlFor ?? (isControl ? (children.props.id ?? fieldId) : undefined);
  const isRequired =
    (group ? required : isControl && children.props.required === true) && markRequired;

  // Outside the `<label>`, so an exact-text match on "Name" still finds a required field. A no-break
  // space binds it to the caption's last word for `text-pretty`.
  const requiredMarker = isRequired ? (
    <span aria-hidden="true" className="text-danger">
      {"\u00A0"}*
    </span>
  ) : null;
  const captionContent = (
    <>
      {label}
      {hint ? <span className="font-normal text-muted"> {hint}</span> : null}
    </>
  );
  // `empty:hidden`: an empty description keeps its `aria-describedby` target without the gap.
  const descriptionSpan = description ? (
    <span id={descriptionId} className="text-xs font-normal text-muted empty:hidden">
      {description}
    </span>
  ) : null;
  // `role="alert"` on the inserted message itself: every refusal arrives by a fresh render.
  const errorSpan = error ? (
    <span id={errorId} role="alert" className="mt-0.5 text-sm font-medium text-danger">
      {error}
    </span>
  ) : null;

  if (group) {
    // `role="group"` rather than a `<fieldset>`, whose legend would leave the subgrid.
    const captionId = `${fieldId}-caption`;
    const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset's rendered legend cannot take the FieldGrid row's caption track
      <div
        role="group"
        aria-labelledby={captionId}
        aria-describedby={describedBy}
        className={`row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 text-sm font-medium ${className}`}
      >
        <span className="self-end text-pretty">
          {/* The marker sits outside the captioned span, so the group's name stays its caption. */}
          <span id={captionId}>{captionContent}</span>
          {requiredMarker}
          {aside}
        </span>
        <span className="grid content-start gap-1">
          {children}
          {descriptionSpan}
          {errorSpan}
        </span>
      </div>
    );
  }

  if (!isControl) {
    // No single control to clone onto. With `htmlFor` the caption is a sibling `<label>`; without,
    // it wraps everything. A child with its own `<label>` (`ImageFileInput`) needs the former.
    const rows = `row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 text-sm font-medium ${className}`;
    const body = (
      <span className="grid content-start gap-1">
        {children}
        {descriptionSpan}
        {errorSpan}
      </span>
    );
    return htmlFor ? (
      <div className={rows}>
        <span className="self-end text-pretty">
          <label htmlFor={htmlFor}>{captionContent}</label>
          {aside}
        </span>
        {body}
      </div>
    ) : (
      // biome-ignore lint/a11y/noLabelWithoutControl: the wrapping branch — the control is `children`, which the rule cannot see through
      <label className={rows}>
        <span className="self-end text-pretty">
          {captionContent}
          {aside}
        </span>
        {body}
      </label>
    );
  }

  const control = cloneElement(children, {
    id: controlId,
    "aria-describedby":
      [children.props["aria-describedby"], descriptionId, errorId].filter(Boolean).join(" ") ||
      undefined,
    // Never clear a caller's own `aria-invalid`.
    "aria-invalid": error ? "true" : children.props["aria-invalid"],
  });

  return (
    <div
      className={`row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 text-sm font-medium ${className}`}
    >
      <span className="self-end text-pretty">
        <label htmlFor={controlId}>{captionContent}</label>
        {requiredMarker}
        {aside ? <span className="ms-1.5">{aside}</span> : null}
      </span>
      {/* `content-start`: the shared subgrid track would otherwise stretch the control to a neighbour's height. */}
      <span className="grid content-start gap-1">
        {control}
        {descriptionSpan}
        {errorSpan}
      </span>
    </div>
  );
}

/**
 * The one checkbox and radio box: 16px, `shrink-0` so a wrapping label never squashes it. The
 * colour comes from `accent-color` in `globals.css`. `form.test.tsx` refuses a visible box without it.
 */
export const choiceClass = "size-4 shrink-0";

/**
 * A radio's focus is drawn on the box it sits in, not round its dot: Preflight and Chromium force a
 * native radio's outline square. `radioRingClass` goes on the rounded box round it; `form.test.tsx`
 * refuses one without the other.
 */
export const radioClass = `${choiceClass} focus-visible:outline-none`;
export const radioRingClass = "has-[input:focus-visible]:focus-ring";

type ChoiceProps = {
  type: "checkbox" | "radio";
  children: ReactNode;
  className?: string;
} & Omit<ComponentPropsWithRef<"input">, "type" | "className" | "children" | "size">;

/**
 * The box sits in a one-line-tall box so it centres on its words' first line however they wrap;
 * the input is written out in each so the label visibly holds it (`noLabelWithoutControl`).
 */
const CHOICE_BOX_LINE = "flex h-lh items-center";

function boxClass(type: ChoiceProps["type"]): string {
  return type === "radio" ? radioClass : choiceClass;
}

/** A ringed radio row gets a corner and 8px of room, given back as a negative margin. */
const CHOICE_ROW_RADIO = `-mx-2 rounded-lg px-2 ${radioRingClass}`;

/** `--spacing(11)` is the 44px floor. */
const CHOICE_ROW_OUTDENT =
  "last:content-end last:pb-[calc((--spacing(11)-1lh)/2)] last:-mb-[calc((--spacing(11)-1lh)/2)]";

/** `docs/engineering/code-notes/components-ui-form.md`, "ChoiceRow". */
export function ChoiceRow({
  type,
  outdent,
  className = "",
  children,
  ...input
}: ChoiceProps & { outdent?: "block-end" }) {
  const radio = type === "radio" ? ` ${CHOICE_ROW_RADIO}` : "";
  return (
    <label
      className={`grid min-h-11 cursor-pointer grid-cols-[auto_1fr] content-center items-start gap-x-3${radio}${outdent ? ` ${CHOICE_ROW_OUTDENT}` : ""} ${className}`.trim()}
    >
      <span className={CHOICE_BOX_LINE}>
        <input type={type} {...input} className={boxClass(type)} />
      </span>
      <span className="text-pretty">{children}</span>
    </label>
  );
}

/**
 * A bordered answer pill: Yes / No, a call's outcome, a staffer's roles. `aside` sits beside the
 * words, outside the label, so a button there never toggles the box; the pill becomes a `<div>`.
 */
/**
 * A chosen pill looks chosen, never like a focused one: a 2px primary edge, the tint and a
 * semibold label, which survives forced colours with the native dot.
 */
const CHOICE_PILL_CHOSEN =
  "has-[input:checked]:border-primary has-[input:checked]:inset-ring has-[input:checked]:inset-ring-primary has-[input:checked]:bg-primary-tint has-[input:checked]:font-semibold";
const CHOICE_PILL_HOVER = "not-has-[input:checked]:hover:bg-surface-sunken";

export function ChoicePill({
  type,
  size = "sm",
  aside,
  className = "",
  children,
  ...input
}: ChoiceProps & { size?: "sm" | "md" | "field"; aside?: ReactNode }) {
  const pill = `rounded-lg border ${size === "field" ? "min-h-12 border-border-strong" : "min-h-11 border-border"} bg-surface transition-colors ${CHOICE_PILL_HOVER} ${CHOICE_PILL_CHOSEN} ${size === "sm" ? "text-sm" : "text-base"}`;
  const row = "grid cursor-pointer grid-cols-[auto_1fr] content-center items-start gap-x-2 py-2";
  const ring = type === "radio" ? ` ${radioRingClass}` : "";
  if (aside === undefined || aside === null || aside === false) {
    return (
      <label className={`${row} ${pill}${ring} px-4 ${className}`.trim()}>
        <span className={CHOICE_BOX_LINE}>
          <input type={type} {...input} className={boxClass(type)} />
        </span>
        <span>{children}</span>
      </label>
    );
  }
  // The label stretches to the pill's full 44px, over its borders (`-my-px`), so the whole height
  // left of the aside is its target.
  return (
    <div className={`flex items-center gap-2 ${pill}${ring} pe-4 ${className}`.trim()}>
      <label className={`${row} -my-px flex-1 self-stretch ps-4`}>
        <span className={CHOICE_BOX_LINE}>
          <input type={type} {...input} className={boxClass(type)} />
        </span>
        <span>{children}</span>
      </label>
      {aside}
    </div>
  );
}

/**
 * A captioned group of choices: a `<fieldset>` whose legend captions as `Field` does, 4px above
 * the body. `required` draws the same `*`; the inputs enforce it.
 */
export function ChoiceFieldset({
  legend,
  hint,
  required = false,
  className = "",
  bodyClassName = "",
  children,
  ...fieldset
}: {
  legend: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
} & Omit<ComponentPropsWithoutRef<"fieldset">, "className" | "children">) {
  return (
    <fieldset className={className || undefined} {...fieldset}>
      <legend className="text-sm font-medium text-pretty">
        {legend}
        {hint ? <span className="font-normal text-muted"> {hint}</span> : null}
        {required ? (
          <span aria-hidden="true" className="text-danger">
            {"\u00A0"}*
          </span>
        ) : null}
      </legend>
      <div className={`mt-1 ${bodyClassName}`.trim()}>{children}</div>
    </fieldset>
  );
}

/** `docs/engineering/code-notes/components-ui-form.md`, "StickyFormActions". */
export function StickyFormActions({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-sticky-actions=""
      className={`sticky bottom-(--tabbar-h) z-10 -mx-4 flex flex-wrap items-center gap-3 border-t border-border bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0 ${className}`}
    >
      <StickyActionsInset />
      {children}
    </div>
  );
}

export function FieldActions({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`col-span-full flex flex-wrap items-center gap-3 ${className}`}>{children}</div>
  );
}

/** `-strong` hues clear AA on both `bg-surface` and `bg-surface-sunken`, wherever a form lands. */
const STATUS_TONE: Record<NoticeTone, string> = {
  success: "text-success-strong",
  danger: "text-danger",
  warning: "text-warning-strong",
  neutral: "text-muted",
};

/** `docs/engineering/code-notes/components-ui-form.md`, "FormStatus". */
export function FormStatus({
  tone = "danger",
  id,
  className = "",
  children,
  occurrenceKey,
}: {
  tone?: NoticeTone;
  id?: string;
  className?: string;
  children?: ReactNode;
  occurrenceKey?: Key;
}) {
  // `Children.toArray`: `{undefined}{null}` is a truthy array.
  if (Children.toArray(children).length === 0) return null;
  if (tone === "success") return <Toast message={children} occurrenceKey={occurrenceKey} />;
  // A status wired to a control (`id`) stays beside it; any other refusal is a toast.
  if ((tone === "danger" || tone === "warning") && !id)
    return <ErrorToast message={children} tone={tone} occurrenceKey={occurrenceKey} />;
  const mark = toneMark(tone);
  return (
    <>
      <p
        id={id}
        role={noticeRole(tone)}
        className={`flex items-start gap-1.5 text-sm font-medium ${STATUS_TONE[tone]} ${className}`}
      >
        {mark ? (
          <span className="flex h-lh shrink-0 items-center">
            <StatusMark variant={mark} />
          </span>
        ) : null}
        <span>{children}</span>
      </p>
      {tone === "danger" ? null : <StatusInView />}
    </>
  );
}
