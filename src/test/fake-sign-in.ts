import { beforeEach, vi } from "vitest";
import { request } from "./harness-state";

type SignInResult = { pending: boolean; shopSlug: string | null };
type SecondFactorResult = { status: string; shopSlug?: string | null };

function signedIn(): SignInResult {
  return { pending: false, shopSlug: null };
}

const fakes = {
  signInDiveDayCredentials: async (_input: unknown): Promise<SignInResult> => signedIn(),
  signInDiveDayMagicLink: async (_input: unknown): Promise<SignInResult> => signedIn(),
  signInDiveDayPasskey: async (_input: unknown): Promise<SignInResult> => signedIn(),
  completeDiveDaySignIn: async (_input: unknown): Promise<SecondFactorResult> => ({
    status: "signed_in",
    shopSlug: null,
  }),
  cancelDiveDaySignIn: async (_input: unknown) => ({ cancelled: true }),
  signOut: async (_input: unknown) => {
    request.session = null;
    return { success: true };
  },
};

export const authApi = {
  signInDiveDayCredentials: vi.fn(fakes.signInDiveDayCredentials),
  signInDiveDayMagicLink: vi.fn(fakes.signInDiveDayMagicLink),
  signInDiveDayPasskey: vi.fn(fakes.signInDiveDayPasskey),
  completeDiveDaySignIn: vi.fn(fakes.completeDiveDaySignIn),
  cancelDiveDaySignIn: vi.fn(fakes.cancelDiveDaySignIn),
  signOut: vi.fn(fakes.signOut),
};

vi.mock("@/db/accounts/auth", async (importOriginal) => {
  const { request } = await import("./harness-state");
  return {
    ...(await importOriginal<typeof import("@/db/accounts/auth")>()),
    auth: vi.fn(async () => request.session),
    getAuth: vi.fn(async () => ({ api: authApi })),
  };
});

beforeEach(() => {
  authApi.signInDiveDayCredentials.mockReset().mockImplementation(fakes.signInDiveDayCredentials);
  authApi.signInDiveDayMagicLink.mockReset().mockImplementation(fakes.signInDiveDayMagicLink);
  authApi.signInDiveDayPasskey.mockReset().mockImplementation(fakes.signInDiveDayPasskey);
  authApi.completeDiveDaySignIn.mockReset().mockImplementation(fakes.completeDiveDaySignIn);
  authApi.cancelDiveDaySignIn.mockReset().mockImplementation(fakes.cancelDiveDaySignIn);
  authApi.signOut.mockReset().mockImplementation(fakes.signOut);
});
