export type WithRawText<Translator extends { raw: (key: never) => unknown }> = {
  raw(key: Parameters<Translator["raw"]>[0]): string;
} & Translator;
