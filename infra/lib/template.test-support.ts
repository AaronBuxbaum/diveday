import type { Template } from "aws-cdk-lib/assertions";
import { z } from "zod";

export function resourcesOf<Properties extends z.ZodType>(
  template: Template,
  type: string,
  properties: Properties,
  match?: Record<string, unknown>,
) {
  return z
    .record(
      z.string(),
      z.looseObject({
        Type: z.string(),
        Properties: properties,
        DeletionPolicy: z.string().optional(),
        DependsOn: z.array(z.string()).optional(),
      }),
    )
    .parse(template.findResources(type, match));
}
