import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WHATSAPP_TEMPLATE_NAME, whatsAppProvider } from "./whatsapp";

const credentials = {
  phoneNumberId: "1234567890",
  accessToken: "EAAG-secret-token",
  templateName: DEFAULT_WHATSAPP_TEMPLATE_NAME,
  templateLanguage: "en_US",
};
const message = { to: "+13055551234", body: "Reef Runner sale mañana.", shopName: "Blue Mantis" };
const noWait = { sleep: async () => {}, random: () => 0 };
const ok = () => new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
const notFound = () => new Response(JSON.stringify({ error: { code: 132001 } }), { status: 404 });
const languagesSent = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body).template.language.code);

describe("whatsAppProvider's template language", () => {
  it("wraps the body in the template in the diver's own language", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok());
    await whatsAppProvider(credentials, fetchImpl, noWait).send({ ...message, locale: "es-ES" });
    expect(languagesSent(fetchImpl)).toEqual(["es_ES"]);
  });

  it("uses the shop's language for a diver with none recorded", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok());
    await whatsAppProvider(credentials, fetchImpl, noWait).send(message);
    expect(languagesSent(fetchImpl)).toEqual(["en_US"]);
  });

  it("sends again in the shop's language when Meta has no template in the diver's", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(notFound()).mockResolvedValue(ok());
    const delivery = await whatsAppProvider(credentials, fetchImpl, noWait).send({
      ...message,
      locale: "es-ES",
    });
    expect(languagesSent(fetchImpl)).toEqual(["es_ES", "en_US"]);
    expect(delivery).toMatchObject({ status: "sent" });
  });
});
