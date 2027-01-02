import { expect, test } from "./fixtures";
import { diver } from "./helpers";

const BUILT_AHEAD = ["/switching/eve", "/product/waivers", "/pricing"];

test("a page built ahead is whole again after every page is refreshed (#2546)", async ({
  request,
}) => {
  const answers = async () => {
    const kept: boolean[] = [];
    for (const path of BUILT_AHEAD)
      for (const language of ["en-US", "es-ES"]) {
        const response = await request.get(path, { headers: { "accept-language": language } });
        expect(response.status(), `${path} in ${language}`).toBe(200);
        expect(await response.text()).not.toContain("<!--$?-->");
        kept.push(response.headers()["cache-control"]?.includes("s-maxage=") ?? false);
      }
    return kept.every(Boolean);
  };
  expect(await answers()).toBe(true);
  const refreshed = await request.post("/api/test/refresh-pages");
  expect(refreshed.status()).toBe(204);
  await expect.poll(answers).toBe(true);
});

test("picking a language throws away no page built ahead", async ({ page, request }) => {
  const age = async () => (await request.get("/pricing")).headers()["x-nextjs-cache"];
  await expect.poll(age).toBe("HIT");
  await page.goto("/s/blue-mantis");
  const header = page.getByRole("banner");
  await header.getByRole("button", { name: diver("shopChrome.languageAriaLabel") }).click();
  await header.getByRole("button", { name: "Español" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Calendario" })).toBeVisible();
  expect(await age()).toBe("HIT");
  await header.getByRole("link", { name: "Cursos", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Cursos" })).toBeVisible();
});
