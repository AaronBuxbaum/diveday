"use client";

import { type ComponentPropsWithRef, useCallback, useEffect, useRef, useState } from "react";

function holds(value: ComponentPropsWithRef<"input">["value"]): boolean {
  return value !== undefined && value !== null && String(value) !== "";
}

/**
 * The `<input>` a `DateField` draws, marking itself `data-empty` because an empty temporal box never
 * matches `::placeholder`; `globals.css` paints its mask in the placeholder's colour. A half-typed
 * box (`validity.badInput`) is not empty. A browser with no month control reads back `text`, and the
 * box marks itself `data-fallback`.
 */
export function DateInput({
  type,
  value,
  defaultValue,
  onInput,
  onBlur,
  ref,
  ...input
}: ComponentPropsWithRef<"input">) {
  const own = useRef<HTMLInputElement | null>(null);
  const [filled, setFilled] = useState(() => holds(value ?? defaultValue));
  const [halfTyped, setHalfTyped] = useState(false);
  const [fallback, setFallback] = useState(false);
  // A stable ref: a fresh callback would re-run the caller's focusing ref on every render.
  const setRef = useCallback(
    (node: HTMLInputElement | null) => {
      own.current = node;
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref],
  );

  // A reset fires no `input` event.
  useEffect(() => {
    const form = own.current?.form;
    if (!form) return;
    const onReset = () => {
      setHalfTyped(false);
      setTimeout(() => setFilled(holds(own.current?.value)), 0);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  useEffect(() => {
    setFallback(Boolean(type) && own.current !== null && own.current.type !== type);
  }, [type]);

  const empty = (value !== undefined ? !holds(value) : !filled) && !halfTyped;
  return (
    <input
      {...input}
      type={type}
      ref={setRef}
      value={value}
      defaultValue={defaultValue}
      data-empty={empty ? "" : undefined}
      data-fallback={fallback ? "" : undefined}
      onInput={(event) => {
        setFilled(event.currentTarget.value !== "");
        setHalfTyped(false);
        onInput?.(event);
      }}
      onBlur={(event) => {
        const box = event.currentTarget;
        setHalfTyped(box.value === "" && box.validity.badInput);
        onBlur?.(event);
      }}
    />
  );
}
