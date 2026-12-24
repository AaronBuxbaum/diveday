import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const IMPORT = 'import { RawImage } from "@/components/ui/RawImage";';
const lint = (body, file) => refusals({ [file]: `${body}\n` }, "rawImageDoor");

describe("rawImageDoor", () => {
  it.each([
    IMPORT,
    'import { RawImage } from "@/components/ui/RawImage.tsx";',
    'export { RawImage } from "./RawImage";',
  ])("refuses %s in a page", (body) => {
    expect(lint(body, "src/app/(marketing)/page.tsx")).toHaveLength(1);
  });

  it.each([
    "src/components/ImageUploadTile.tsx",
    "src/app/s/[shopSlug]/opengraph-image.tsx",
    "src/app/(token)/ready/[token]/_components/OwnPhotoControl.tsx",
  ])("leaves %s, which draws a picture next/image cannot serve, alone", (file) => {
    expect(lint(IMPORT, file)).toEqual([]);
  });
});
