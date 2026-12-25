import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { JsonLd } from "./JsonLd";

it("writes the graph as JSON a crawler can parse, and lets no value close the script", () => {
  const name = `"Reef" & Wreck </script><script>alert(1)</script>`;
  const html = renderToStaticMarkup(<JsonLd data={{ "@type": "Course", name }} />);
  const [, body = ""] = /^<script type="application\/ld\+json">(.*)<\/script>$/s.exec(html) ?? [];
  expect(body).not.toContain("<");
  expect(JSON.parse(body)).toEqual({ "@type": "Course", name });
});
