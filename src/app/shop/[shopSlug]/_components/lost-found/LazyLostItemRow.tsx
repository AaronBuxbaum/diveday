"use client";

import dynamic from "next/dynamic";

export const LazyLostItemRow = dynamic(() =>
  import("./LostItemRow").then((module) => module.LostItemRow),
);
