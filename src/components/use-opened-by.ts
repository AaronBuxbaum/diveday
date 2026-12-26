"use client";

import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

export function useOpenedBy(landed: boolean): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [open, setOpen] = useState(landed);

  useEffect(() => {
    if (landed) setOpen(true);
  }, [landed]);

  return [open, setOpen];
}
