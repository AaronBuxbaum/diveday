"use client";

import dynamic from "next/dynamic";

/** The sightings row in a chunk of its own: it shows only after a dive, so the dock never downloads it. */
export const LazySeenGroup = dynamic(() =>
  import("./SeenGroup").then((module) => module.SeenGroup),
);
