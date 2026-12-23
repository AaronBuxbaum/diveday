import { expect, it } from "vitest";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { diverTranslator } from "@/i18n/messages";
import { anElement } from "@/test/element-of";

import { ShopPhotoStrip } from "./ShopPhotoStrip";

it("passes serializable thumbnail data across the server-to-client boundary", () => {
  const t = diverTranslator("en-US");
  const strip = ShopPhotoStrip({ urls: ["/shop.jpg"], label: "Shop photos", t });
  const lightbox = anElement(strip?.type === PhotoLightbox ? strip : strip?.props.children);
  expect(lightbox.type).toBe(PhotoLightbox);
  // Next serializes these props before the client can hydrate the photo controls.
  expect(() => structuredClone(lightbox.props)).not.toThrow();
});
