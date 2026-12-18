"use client";

import { useState } from "react";

export function useOpenFloor(floor: boolean) {
  const [open, setOpen] = useState(floor);
  const [seenFloor, setSeenFloor] = useState(floor);
  if (floor !== seenFloor) {
    setSeenFloor(floor);
    if (floor) setOpen(true);
  }
  return [open, setOpen] as const;
}
