import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";
import { BUTTON_RADIUS } from "@/components/ui/button";

/**
 * A loading face is the page's own primitives, pending (ADR 20261104-loading-face-is-the-primitives-pending-face).
 * The one place the pulse and bar fill are spelled; `check-loading-skeletons.mjs` fails either in a `loading.tsx`.
 */
const PULSE = "animate-pulse";
const FILL = "bg-surface-sunken";

/** A bone's corner is the corner of the thing it stands for, read off that thing's own class string. */
export const BONE_SHAPE = {
  line: "rounded",
  control: BUTTON_RADIUS.rounded,
  pill: BUTTON_RADIUS.pill,
  inset: "rounded-inset",
  panel: "rounded-panel",
  media: "rounded-xl",
  bleed: "",
} as const;

export type BoneShape = keyof typeof BONE_SHAPE;

export function boneClass(shape: BoneShape = "line", className = ""): string {
  return `${className} ${BONE_SHAPE[shape]} ${FILL}`.replace(/\s+/g, " ").trim();
}

type Polymorphic<T extends ElementType, Own> = Own & { as?: T } & Omit<
    ComponentPropsWithoutRef<T>,
    keyof Own | "as"
  >;

/** One bar: size from the caller (`h-lh` reads the line box exactly), corner and fill from here. */
export function Bone<T extends ElementType = "div">({
  as,
  shape = "line",
  className = "",
  ...rest
}: Polymorphic<T, { shape?: BoneShape; className?: string }>) {
  const Tag: ElementType = as ?? "div";
  return <Tag {...rest} className={boneClass(shape, className)} />;
}

/** The pulse wrapper round a loading face's bars and pending shells. */
export function Pending<T extends ElementType = "div">({
  as,
  className = "",
  children,
  ...rest
}: Polymorphic<T, { className?: string; children?: ReactNode }>) {
  const Tag: ElementType = as ?? "div";
  return (
    <Tag {...rest} className={`${PULSE} ${className}`.trim()}>
      {children}
    </Tag>
  );
}
