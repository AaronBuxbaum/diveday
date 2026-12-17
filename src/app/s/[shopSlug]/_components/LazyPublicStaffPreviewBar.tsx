"use client";

import dynamic from "next/dynamic";

/** **The staff preview bar for a public page, loaded on its own.** */
export const LazyPublicStaffPreviewBar = dynamic(() =>
  import("./PublicStaffPreviewBar").then((module) => module.PublicStaffPreviewBar),
);
