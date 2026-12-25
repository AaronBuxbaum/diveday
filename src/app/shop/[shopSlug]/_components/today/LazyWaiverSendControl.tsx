"use client";

import dynamic from "next/dynamic";

export const LazyWaiverSendControl = dynamic(() =>
  import("./WaiverSendControl").then((module) => module.WaiverSendControl),
);
