import { describe, expect, it } from "vitest";
import { authorizePath } from "../src/lib/launcher/validate";
import { loginTarget, safeNextPath } from "../src/lib/safe-next";

describe("safeNextPath", () => {
  it("accepts allowlisted player pages, dropping query and fragment", () => {
    for (const p of ["/redeem", "/download", "/account"]) expect(safeNextPath(p)).toBe(p);
    expect(safeNextPath("/redeem?x=1")).toBe("/redeem");
    expect(safeNextPath("/download#top")).toBe("/download");
  });

  it("rejects open redirects, encoded variants and non-allowlisted paths", () => {
    for (const bad of [
      "//evil.com",
      "/\\evil.com",
      "\\\\evil",
      "https://evil",
      "javascript:alert(1)",
      "data:text/html,x",
      "%2F%2Fevil",
      "%5Cevil",
      "%252F%252Fevil",
      "/%09/evil",
      "/%2F/evil",
      "/%5Cevil",
      "/redeem@evil",
      "/redeem/../admin",
      "/%252e%252e/admin",
      "/admin/keys",
      "/reset-password",
      " /redeem",
      "/redeem\n",
      "/redeem ",
      "/redeem\u0085",
      "/redeem?x=%E0%A4%A", // malformed escape
      "/redeem?u=https://evil",
      "/redeem?x=%25252525252525",
      "",
      "/redeem" + "a".repeat(1000),
      "/" + "a".repeat(5000),
    ]) {
      expect(safeNextPath(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("rejects non-strings", () => {
    for (const bad of [null, undefined, 1, {}, ["/redeem"]]) expect(safeNextPath(bad)).toBeNull();
  });
});

describe("loginTarget", () => {
  const launcher = authorizePath({
    ok: true,
    clientId: "twaz-launcher",
    redirectUri: "http://127.0.0.1:43123/callback",
    state: "abcdefghijklmnop",
    codeChallenge: "A".repeat(43),
  });

  it("keeps the launcher next verbatim and accepts player pages", () => {
    expect(loginTarget(launcher)).toBe(launcher);
    expect(loginTarget("/redeem")).toBe("/redeem");
  });

  it("returns null for bad input", () => {
    for (const bad of ["//evil.com", "/admin/keys", "/launcher/authorize", "", null]) expect(loginTarget(bad)).toBeNull();
  });
});
