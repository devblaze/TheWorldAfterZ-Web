/**
 * Pure helpers for the production smoke script. Kept separate so unit tests can
 * cover Cloudflare 403 classification without launching a browser or hitting prod.
 */

export type HttpProbe = {
  url: string;
  status: number;
  cfRay: string | null;
  server: string | null;
};

export const SCHEDULE_SKIP_NOTICE =
  "prod-smoke skipped: no in-network runner; GitHub-hosted IPs are blocked by Cloudflare";

export const CF_403_SOFT_FAIL_NOTICE =
  "prod-smoke: every response was HTTP 403 with Cloudflare markers (GitHub-hosted IPs are blocked); not failing the job";

type HeaderSource =
  | { get(name: string): string | null }
  | Record<string, string | null | undefined>;

export function headerOf(headers: HeaderSource, name: string): string | null {
  if (typeof (headers as { get?: unknown }).get === "function") {
    const v = (headers as { get(name: string): string | null }).get(name);
    return v && v.trim() ? v.trim() : null;
  }
  const rec = headers as Record<string, string | null | undefined>;
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(rec)) {
    if (key.toLowerCase() === want && value && value.trim()) return value.trim();
  }
  return null;
}

export function probeFromResponse(
  url: string,
  status: number,
  headers: HeaderSource,
): HttpProbe {
  return {
    url,
    status,
    cfRay: headerOf(headers, "cf-ray"),
    server: headerOf(headers, "server"),
  };
}

export function isCloudflare403(
  probe: Pick<HttpProbe, "status" | "cfRay" | "server">,
): boolean {
  if (probe.status !== 403) return false;
  if (probe.cfRay) return true;
  return (probe.server ?? "").toLowerCase().includes("cloudflare");
}

export function allProbesAreCloudflare403(
  probes: ReadonlyArray<Pick<HttpProbe, "status" | "cfRay" | "server">>,
): boolean {
  return probes.length > 0 && probes.every(isCloudflare403);
}

export function formatProbeLine(probe: HttpProbe): string {
  return `${probe.status} ${probe.url} server=${probe.server ?? "-"} cf-ray=${probe.cfRay ?? "-"}`;
}

export function parseSoftFailFlag(
  argv: string[] = process.argv,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (argv.includes("--soft-fail-cloudflare-403")) return true;
  const value = (env.SMOKE_SOFT_FAIL_CF_403 ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}
