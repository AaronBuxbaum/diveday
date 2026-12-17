"use client";

import dynamic from "next/dynamic";

/** **The idle-session guard for the 404 page, loaded on its own.** */
export const LazyStaffActivity = dynamic(() =>
  import("@/components/StaffActivity").then((module) => module.StaffActivity),
);
