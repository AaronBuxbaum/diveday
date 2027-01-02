import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Every link-preview card in the tree, as a repository-relative path. */
export const REAL_CARDS = [
  "src/app/(marketing)/(live)/water/[area]/opengraph-image.tsx",
  "src/app/(token)/recap/[token]/opengraph-image.tsx",
  "src/app/link-card/route.tsx",
  "src/app/s/[shopSlug]/conditions/opengraph-image.tsx",
  "src/app/s/[shopSlug]/opengraph-image.tsx",
  "src/app/s/[shopSlug]/trips/[id]/opengraph-image.tsx",
];

export const realCard = (file) => readFileSync(path.join(ROOT, file), "utf8");

const HEAD = [
  'import { ImageResponse } from "next/og";',
  'import { CARD_STYLE, OG_COLORS, OG_WORDMARK, ogCredit, ogFooter } from "@/app/_og/card";',
  'import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";',
];

/** A card DiveDay owns, as a function declaration (`shape: "function"`) or an arrow. */
export function ownCard({ head = HEAD, body = "{OG_WORDMARK}", shape = "function" } = {}) {
  const render = [
    "  await allowSvgRasterization();",
    "  return new ImageResponse(",
    "    <div style={CARD_STYLE}>",
    `      ${body}`,
    "      {ogFooter()}",
    "    </div>,",
    "  );",
  ];
  const open =
    shape === "function"
      ? "export default async function Image() {"
      : "export const GET = async () => {";
  return [...head, "", open, ...render, shape === "function" ? "}" : "};", ""].join("\n");
}

/** A shop's card: the shop's words, DiveDay's credit at the foot, the lockup only on the fallback. */
export function shopCard({ head = HEAD, fallback = "{OG_WORDMARK}", body = "{ogCredit()}" } = {}) {
  return [
    ...head,
    "",
    "function Fallback() {",
    `  return <div style={CARD_STYLE}>${fallback}</div>;`,
    "}",
    "",
    "export default async function Image() {",
    "  await allowSvgRasterization();",
    "  return new ImageResponse(",
    "    <div style={CARD_STYLE}>",
    "      <p style={{ color: OG_COLORS.primary }}>Blue Mantis Divers</p>",
    `      ${body}`,
    "    </div>,",
    "  );",
    "}",
    "",
  ].join("\n");
}

export const HEAD_LINES = HEAD;
