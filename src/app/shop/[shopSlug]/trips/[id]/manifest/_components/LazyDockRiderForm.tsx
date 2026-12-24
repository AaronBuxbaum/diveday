"use client";

import dynamic from "next/dynamic";

/** The walk-up form in a chunk of its own: it shows only at the dock, so no later checkpoint downloads it. */
export const LazyDockRiderForm = dynamic(() =>
  import("./DockRiderForm").then((module) => module.DockRiderForm),
);
