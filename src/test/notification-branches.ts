import { z } from "zod";
import { notificationSchema } from "@/lib/messages/notifications/kinds";

export function unwrapType(type: z.ZodType): z.ZodType {
  let inner = type;
  while ("innerType" in inner.def && inner.def.innerType instanceof z.ZodType) {
    inner = inner.def.innerType;
  }
  return inner;
}

export function firstLiteral(type: z.ZodType | undefined): string | undefined {
  const value = type instanceof z.ZodLiteral ? type.def.values[0] : undefined;
  return value === undefined ? undefined : String(value);
}

export function flatBranches(): z.ZodObject[] {
  return notificationSchema.def.left.options
    .flatMap((option): z.ZodType[] => (option instanceof z.ZodUnion ? option.options : [option]))
    .filter((option): option is z.ZodObject => option instanceof z.ZodObject);
}
