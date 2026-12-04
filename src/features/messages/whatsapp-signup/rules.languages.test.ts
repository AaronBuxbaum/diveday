import { describe, expect, it, vi } from "vitest";
import { finishEmbeddedSignup } from "./rules";

const copy = (body: string) => ({ body, exampleShopName: "Blue Mantis", exampleMessage: "Hi" });
const input = {
  wabaId: "waba-1",
  phoneNumberId: "phone-1",
  templateName: "diveday_courtesy_update",
  templateLanguage: "en_US",
  templateCopy: copy("Hi! An update from {{1}}: {{2}} Reply here with any questions."),
  otherLanguages: [
    {
      language: "es_ES",
      copy: copy("¡Hola! Un aviso de {{1}}: {{2}} Responde aquí si tienes alguna pregunta."),
    },
  ],
  registrationPin: null,
  accessToken: "EAAG-business-token",
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const templatesPosted = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls
    .filter(([url]) => String(url).includes("/message_templates"))
    .map(([, init]) => JSON.parse(init.body).language);

describe("finishEmbeddedSignup's template languages", () => {
  it("submits the template in the shop's language and every other one DiveDay writes", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(200, { success: true }))
      .mockResolvedValue(json(200, { id: "template-1", status: "PENDING" }));
    const result = await finishEmbeddedSignup(input, fetchImpl);
    expect(result).toMatchObject({ status: "completed" });
    expect(templatesPosted(fetchImpl)).toEqual(["en_US", "es_ES"]);
  });

  it("still connects when Meta refuses another language", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(200, { success: true }))
      .mockResolvedValueOnce(json(200, { id: "template-1", status: "PENDING" }))
      .mockResolvedValue(json(400, { error: { code: 100 } }));
    expect(await finishEmbeddedSignup(input, fetchImpl)).toMatchObject({ status: "completed" });
  });
});
