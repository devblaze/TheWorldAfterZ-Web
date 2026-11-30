import { describe, expect, it } from "vitest";
import {
  allProbesAreCloudflare403,
  headerOf,
  isCloudflare403,
  parseSoftFailFlag,
  probeFromResponse,
  type HttpProbe,
} from "../scripts/smoke-prod-lib";

function probe(partial: Partial<HttpProbe> & { status: number }): HttpProbe {
  return {
    url: partial.url ?? "https://example.test/",
    status: partial.status,
    cfRay: partial.cfRay ?? null,
    server: partial.server ?? null,
  };
}

describe("isCloudflare403", () => {
  it("matches 403 with a cf-ray header", () => {
    expect(isCloudflare403(probe({ status: 403, cfRay: "a62a5da06a82b23b-CMH" }))).toBe(true);
  });

  it("matches 403 with server: cloudflare", () => {
    expect(isCloudflare403(probe({ status: 403, server: "cloudflare" }))).toBe(true);
  });

  it("matches 403 with a mixed-case CloudFlare server header", () => {
    expect(isCloudflare403(probe({ status: 403, server: "CloudFlare" }))).toBe(true);
  });

  it("does not match 403 without Cloudflare markers", () => {
    expect(isCloudflare403(probe({ status: 403, server: "nginx" }))).toBe(false);
  });

  it("does not match 200 even when Cloudflare headers are present", () => {
    expect(
      isCloudflare403(probe({ status: 200, cfRay: "abc123-CMH", server: "cloudflare" })),
    ).toBe(false);
  });

  it("does not match other error statuses with Cloudflare markers", () => {
    expect(isCloudflare403(probe({ status: 500, cfRay: "abc123-CMH", server: "cloudflare" }))).toBe(
      false,
    );
    expect(isCloudflare403(probe({ status: 0, cfRay: "abc123-CMH" }))).toBe(false);
  });
});

describe("allProbesAreCloudflare403", () => {
  it("is false for an empty list", () => {
    expect(allProbesAreCloudflare403([])).toBe(false);
  });

  it("is true when every recorded response is a Cloudflare 403", () => {
    expect(
      allProbesAreCloudflare403([
        probe({ status: 403, cfRay: "one" }),
        probe({ status: 403, server: "cloudflare" }),
      ]),
    ).toBe(true);
  });

  it("is false when any response is a 200, including Cloudflare-fronted 200s", () => {
    expect(
      allProbesAreCloudflare403([
        probe({ status: 403, cfRay: "one" }),
        probe({ status: 200, cfRay: "two", server: "cloudflare" }),
      ]),
    ).toBe(false);
  });

  it("is false when a network failure (status 0) is mixed in", () => {
    expect(
      allProbesAreCloudflare403([
        probe({ status: 403, cfRay: "one" }),
        probe({ status: 0 }),
      ]),
    ).toBe(false);
  });
});

describe("headerOf and probeFromResponse", () => {
  it("reads Headers.get case-insensitively", () => {
    const headers = new Headers({ "CF-RAY": "abc", Server: "cloudflare" });
    expect(headerOf(headers, "cf-ray")).toBe("abc");
    expect(headerOf(headers, "server")).toBe("cloudflare");
  });

  it("reads plain record headers case-insensitively", () => {
    expect(headerOf({ "CF-RAY": "abc" }, "cf-ray")).toBe("abc");
    expect(headerOf({ server: "  cloudflare  " }, "Server")).toBe("cloudflare");
  });

  it("builds a probe from a Response-like object", () => {
    const probeResult = probeFromResponse("https://example.test/", 403, {
      "cf-ray": "abc",
      server: "cloudflare",
    });
    expect(probeResult).toEqual({
      url: "https://example.test/",
      status: 403,
      cfRay: "abc",
      server: "cloudflare",
    });
    expect(isCloudflare403(probeResult)).toBe(true);
  });
});

describe("parseSoftFailFlag", () => {
  it("accepts the CLI flag", () => {
    expect(parseSoftFailFlag(["node", "smoke-prod.ts", "--soft-fail-cloudflare-403"], {})).toBe(
      true,
    );
  });

  it("accepts SMOKE_SOFT_FAIL_CF_403=1/true/yes and rejects other values", () => {
    expect(parseSoftFailFlag([], { SMOKE_SOFT_FAIL_CF_403: "1" })).toBe(true);
    expect(parseSoftFailFlag([], { SMOKE_SOFT_FAIL_CF_403: "true" })).toBe(true);
    expect(parseSoftFailFlag([], { SMOKE_SOFT_FAIL_CF_403: "YES" })).toBe(true);
    expect(parseSoftFailFlag([], { SMOKE_SOFT_FAIL_CF_403: "0" })).toBe(false);
    expect(parseSoftFailFlag([], {})).toBe(false);
  });
});
