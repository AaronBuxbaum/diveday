import { z } from "zod";
import { record } from "@/test/narrow";

export async function loadExtensionScripts(...files: string[]): Promise<Record<string, unknown>> {
  for (const file of files) {
    await import(/* @vite-ignore */ new URL(`../../extension/${file}`, import.meta.url).href);
  }
  return record(Reflect.get(globalThis, "DiveDayCertCheck"));
}

const agencyPages = z.record(
  z.string(),
  z.looseObject({
    url: z.string(),
    origins: z.array(z.string()).optional(),
    signIn: z.boolean().optional(),
  }),
);

export type ExtensionAgencyPages = z.infer<typeof agencyPages>;

export function extensionAgencyPages(value: unknown): ExtensionAgencyPages {
  return agencyPages.parse(value);
}
