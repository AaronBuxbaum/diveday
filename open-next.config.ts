import type { OpenNextConfig } from "@opennextjs/aws/types/open-next.js";

export default {
  default: {
    override: {
      wrapper: "aws-web-function",
      converter: "node",
      incrementalCache: "s3-lite",
      tagCache: "dynamodb-nextMode",
      queue: "sqs-lite",
    },
  },
  dangerous: { middlewareHeadersOverrideNextConfigHeaders: true },
  buildCommand: "pnpm build",
} satisfies OpenNextConfig;
