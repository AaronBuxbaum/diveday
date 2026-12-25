"use client";

import type { CompiledMessage } from "@eloqnt/icu-minify/format";
import { createContext } from "react";

/** One message, parsed. */
export type StaffWord = CompiledMessage;

/** A picked part of the staff bundle, each message already parsed by the server. */
export type StaffWords = { [key: string]: StaffWord | StaffWords };

export const StaffWordsContext = createContext<{
  locale: string;
  timeZone: string;
  words: StaffWords;
} | null>(null);
