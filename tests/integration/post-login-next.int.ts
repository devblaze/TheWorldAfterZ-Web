// Post-login "next": requireUserPage keeps only allowlisted pages, loginAction forwards them to signIn.
// The failed-login path is covered end-to-end against a production build instead (see PR).
// @/auth is mocked (no session, recorded signIn) so no users are created and nothing needs cleanup.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { authorizePath } from "@/lib/launcher/validate";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

class Redirect extends Error {
  constructor(public url: string) {
    super(`NEXT_REDIRECT ${url}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const signIn = vi.fn();
vi.mock("@/auth", () => ({ auth: async () => null, signIn: (...a: unknown[]) => signIn(...a), signOut: vi.fn() }));

const { requireUserPage } = await import("@/lib/session");
const { loginAction } = await import("@/app/actions");

/** The url a call redirected to (fails if it did not redirect). */
async function redirectOf(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(Redirect);
  return (e as Redirect).url;
}

const launcherNext = authorizePath({
  ok: true,
  clientId: "twaz-launcher",
  redirectUri: "http://127.0.0.1:43123/callback",
  state: "abcdefghijklmnop",
  codeChallenge: "A".repeat(43),
});

const BAD_NEXTS = ["//evil.com", "/\\evil.com", "https://evil.com", "%2F%2Fevil", "%252F%252Fevil", "/admin/keys"];

describe("requireUserPage when signed out", () => {
  it("returns to allowlisted pages after login", async () => {
    expect(await redirectOf(requireUserPage("/redeem"))).toBe("/login?next=%2Fredeem");
    expect(await redirectOf(requireUserPage("/download"))).toBe("/login?next=%2Fdownload");
  });

  it("drops a missing or non-allowlisted next", async () => {
    expect(await redirectOf(requireUserPage())).toBe("/login");
    for (const bad of BAD_NEXTS) expect(await redirectOf(requireUserPage(bad)), bad).toBe("/login");
  });
});

describe("loginAction", () => {
  const form = (next?: string) => {
    const f = new FormData();
    f.set("email", "player@example.test");
    f.set("password", "correct horse battery");
    if (next !== undefined) f.set("next", next);
    return f;
  };
  const redirectToFor = async (next?: string) => {
    signIn.mockReset();
    signIn.mockResolvedValue(undefined);
    await loginAction(form(next));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn.mock.calls[0][0]).toBe("credentials");
    return (signIn.mock.calls[0][1] as { redirectTo: string }).redirectTo;
  };

  beforeEach(() => signIn.mockReset());

  it("passes the submitted credentials through", async () => {
    await redirectToFor("/redeem");
    expect(signIn.mock.calls[0][1]).toMatchObject({ email: "player@example.test", password: "correct horse battery" });
  });

  it("sends allowlisted pages and launcher authorize paths through unchanged", async () => {
    expect(await redirectToFor("/redeem")).toBe("/redeem");
    expect(await redirectToFor("/download")).toBe("/download");
    expect(launcherNext.startsWith("/launcher/authorize?")).toBe(true);
    expect(await redirectToFor(launcherNext)).toBe(launcherNext);
  });

  it("falls back to /account for unsafe or missing next", async () => {
    for (const bad of BAD_NEXTS) expect(await redirectToFor(bad), bad).toBe("/account");
    expect(await redirectToFor()).toBe("/account");
  });
});
