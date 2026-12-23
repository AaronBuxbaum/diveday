import { z } from "zod";

export const extensionManifest = z.looseObject({
  version: z.string(),
  host_permissions: z.array(z.string()),
});

export const stagedManifest = z.looseObject({
  content_scripts: z.array(z.looseObject({ matches: z.array(z.string()) })),
  host_permissions: z.array(z.string()),
  optional_host_permissions: z.array(z.string()).optional(),
});

export const storedState = z.looseObject({
  cookies: z.array(
    z.looseObject({
      name: z.string(),
      value: z.string(),
      domain: z.string(),
      path: z.string(),
      expires: z.number(),
      httpOnly: z.boolean(),
      secure: z.boolean(),
      sameSite: z.enum(["Strict", "Lax", "None"]),
    }),
  ),
});
