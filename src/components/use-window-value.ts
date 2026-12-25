"use client";

import { useEffect, useEffectEvent, useState } from "react";

/** A value read from the window after mount, and read again on each named event. */
export function useWindowValue<T>(
  initial: T,
  events: readonly string[],
  subject: string,
  read: (subject: string, event: Event | null) => T,
): T {
  const [value, setValue] = useState(initial);
  const onRead = useEffectEvent((among: string, event: Event | null) =>
    setValue(read(among, event)),
  );
  const names = events.join(" ");
  useEffect(() => {
    const onEvent = (event: Event) => onRead(subject, event);
    onRead(subject, null);
    const listened = names.split(" ");
    for (const name of listened) window.addEventListener(name, onEvent);
    return () => {
      for (const name of listened) window.removeEventListener(name, onEvent);
    };
  }, [names, subject]);
  return value;
}
