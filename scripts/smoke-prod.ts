/**
 * Production smoke check for https://theworldafterz.ncatechsolutions.org
 *
 *   npx playwright install chromium   # once
 *   npm run smoke:prod
 *   npm run smoke:prod -- --wait-for-deploy
 *
 * Checks: `/` is 200; every gallery webp in src/content/screens.ts is 200
 * image/webp; Playwright loads `/`, `/login`, `/register` with 0 CSP console
 * errors, no failed requests or page errors, and every <img> decoded.
 *
 * --wait-for-deploy polls until `/api/version` (or, if that is missing, the
 * homepage HTML / `_next/static` asset set) shows a new deploy, then runs the
 * checks. SHA is often "unknown" because EasyDeploy does not pass a Git build
 * arg and `.git` is dockerignored; `builtAt` still changes on every image build.
 *
 * GitHub-hosted runners are blocked by Cloudflare (HTTP 403 with cf-ray /
 * server: cloudflare). Pass --soft-fail-cloudflare-403 or
 * SMOKE_SOFT_FAIL_CF_403=1 so that if every recorded response is a Cloudflare
 * 403 the script warns, writes a job summary, and exits 0. Any other failure
 * (non-403 errors, mixed results, CSP errors once the site is reachable) still
 * fails. The script is safe to run locally:
 *
 *   PLAYWRIGHT_CHROME_PATH=/usr/bin/google-chrome npm run smoke:prod
 *
 * Env: PROD_URL, EXPECTED_SHA, COMMIT_TIME, DEPLOY_TIMEOUT_MS, POLL_MS,
 *      SMOKE_SOFT_FAIL_CF_403, PLAYWRIGHT_CHROME_PATH, PLAYWRIGHT_CHANNEL,
 *      GITHUB_STEP_SUMMARY
 */
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium, type Page } from "playwright";
import { screens } from "../src/content/screens";
import {
  allProbesAreCloudflare403,
  CF_403_SOFT_FAIL_NOTICE,
  formatProbeLine,
  parseSoftFailFlag,
  probeFromResponse,
  type HttpProbe,
} from "./smoke-prod-lib";

const DEFAULT_URL = "https://theworldafterz.ncatechsolutions.org";
const PATHS = ["/", "/login", "/register"] as const;
const IGNORED_PATHS = new Set(["/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]);

type Args = {
  url: string;
  waitForDeploy: boolean;
  timeoutMs: number;
  pollMs: number;
  expectedSha: string | null;
  commitTime: Date | null;
  skipBrowser: boolean;
  softFailCf403: boolean;
};

type Version = { sha: string | null; builtAt: string | null; status: number };
type Snapshot = {
  version: Version;
  htmlHash: string;
  assets: string[];
  homeStatus: number;
};

const probes: HttpProbe[] = [];
let softFailCf403 = false;

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  if (i === -1 || i + 1 >= process.argv.length) return null;
  return process.argv[i + 1] ?? null;
}

function parseArgs(): Args {
  const url = (argValue("--url") || process.env.PROD_URL || DEFAULT_URL).replace(/\/+$/, "");
  const timeoutMs = Number(argValue("--timeout-ms") || process.env.DEPLOY_TIMEOUT_MS || 15 * 60 * 1000);
  const pollMs = Number(argValue("--poll-ms") || process.env.POLL_MS || 15_000);
  const sha = argValue("--expected-sha") || process.env.EXPECTED_SHA || process.env.GITHUB_SHA || null;
  const rawTime = argValue("--commit-time") || process.env.COMMIT_TIME || null;
  return {
    url,
    waitForDeploy: process.argv.includes("--wait-for-deploy"),
    timeoutMs,
    pollMs,
    expectedSha: sha ? sha.trim() : null,
    commitTime: rawTime ? new Date(rawTime) : null,
    skipBrowser: process.argv.includes("--skip-browser"),
    softFailCf403: parseSoftFailFlag(),
  };
}

function softPass(detail: string): never {
  console.warn(`WARN: ${CF_403_SOFT_FAIL_NOTICE}`);
  if (detail) console.warn(detail);
  for (const probe of probes) {
    console.warn(`  ${formatProbeLine(probe)}`);
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const lines = [
      "## prod-smoke: Cloudflare 403 (warning, job succeeded)",
      "",
      CF_403_SOFT_FAIL_NOTICE,
      "",
      detail,
      "",
      ...probes.map((probe) => `- \`${formatProbeLine(probe)}\``),
      "",
    ];
    appendFileSync(summary, `${lines.join("\n")}\n`);
  }
  process.exit(0);
}

function maybeSoftPass(detail: string): void {
  if (softFailCf403 && allProbesAreCloudflare403(probes)) {
    softPass(detail);
  }
}

function fail(message: string): never {
  maybeSoftPass(message);
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function log(message: string) {
  console.log(message);
}

function digest(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

function screenPaths(): string[] {
  const paths = new Set<string>();
  for (const s of screens) {
    paths.add(s.src);
    paths.add(s.thumb);
  }
  return [...paths].sort();
}

function isIgnored(url: string, origin: string): boolean {
  try {
    const u = new URL(url);
    if (u.origin !== origin && u.origin !== "null") {
      // Third-party: still report, but ignore browser-internal.
    }
    const path = u.pathname;
    if (IGNORED_PATHS.has(path)) return true;
    if (path.endsWith("/favicon.ico")) return true;
    if (u.protocol === "chrome-extension:" || u.protocol === "devtools:") return true;
    return false;
  } catch {
    return false;
  }
}

async function probedFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    const res = await fetch(url, init);
    probes.push(probeFromResponse(url, res.status, res.headers));
    return res;
  } catch (err) {
    probes.push({ url, status: 0, cfRay: null, server: null });
    throw err;
  }
}

async function fetchVersion(base: string): Promise<Version> {
  try {
    const res = await probedFetch(`${base}/api/version`, { redirect: "manual", headers: { accept: "application/json" } });
    if (res.status !== 200) return { sha: null, builtAt: null, status: res.status };
    const body = (await res.json()) as { sha?: string | null; builtAt?: string | null };
    return {
      sha: typeof body.sha === "string" && body.sha ? body.sha : null,
      builtAt: typeof body.builtAt === "string" && body.builtAt ? body.builtAt : null,
      status: 200,
    };
  } catch {
    return { sha: null, builtAt: null, status: 0 };
  }
}

async function snapshot(base: string): Promise<Snapshot> {
  const [version, home] = await Promise.all([
    fetchVersion(base),
    probedFetch(base, { redirect: "manual", headers: { accept: "text/html" } }),
  ]);
  const html = home.status === 200 ? await home.text() : "";
  const assets = [...html.matchAll(/\/_next\/static\/[^"' )\s]+/g)].map((m) => m[0]!).sort();
  return {
    version,
    htmlHash: html ? digest(html) : `status-${home.status}`,
    assets,
    homeStatus: home.status,
  };
}

function shaMatches(expected: string, actual: string | null): boolean {
  if (!actual) return false;
  return actual === expected || expected.startsWith(actual) || actual.startsWith(expected);
}

function deployDetected(initial: Snapshot, current: Snapshot, args: Args, startedAt: Date): boolean {
  if (args.expectedSha && shaMatches(args.expectedSha, current.version.sha)) return true;
  if (current.version.status === 200 && initial.version.status !== 200) return true;
  if (
    current.version.builtAt &&
    current.version.builtAt !== initial.version.builtAt &&
    current.version.status === 200
  ) {
    return true;
  }
  // Deploy already finished before polling started: builtAt is at or after the
  // commit / workflow start (allow 5 minutes of clock skew / build start).
  if (current.version.builtAt) {
    const built = Date.parse(current.version.builtAt);
    const reference = args.commitTime ?? startedAt;
    if (!Number.isNaN(built) && built >= reference.getTime() - 5 * 60 * 1000) {
      if (current.version.builtAt !== initial.version.builtAt || shaMatches(args.expectedSha ?? "", current.version.sha)) {
        return true;
      }
      // Same builtAt as the first poll, but it is already newer than the commit.
      if (built >= reference.getTime() - 5 * 60 * 1000 && initial.version.builtAt === current.version.builtAt) {
        return true;
      }
    }
  }
  if (current.homeStatus === 200 && current.htmlHash !== initial.htmlHash) return true;
  if (current.assets.join(" ") !== initial.assets.join(" ") && current.assets.length > 0) return true;
  return false;
}

function describeSnap(s: Snapshot): string {
  const v =
    s.version.status === 200
      ? `version sha=${s.version.sha ?? "unknown"} builtAt=${s.version.builtAt ?? "n/a"}`
      : `version HTTP ${s.version.status}`;
  return `/ HTTP ${s.homeStatus} html=${s.htmlHash} assets=${s.assets.length} ${v}`;
}

async function waitForDeploy(args: Args): Promise<void> {
  const startedAt = new Date();
  log(`waiting for prod deploy at ${args.url} (timeout ${args.timeoutMs}ms)`);
  const initial = await snapshot(args.url);
  log(`initial: ${describeSnap(initial)}`);
  maybeSoftPass(`stopped waiting after ${probes.length} Cloudflare 403 response(s); not polling for a deploy`);
  if (deployDetected(initial, initial, args, startedAt) && args.expectedSha && shaMatches(args.expectedSha, initial.version.sha)) {
    log("deploy already visible (SHA match)");
    return;
  }
  const deadline = Date.now() + args.timeoutMs;
  let last: Snapshot = initial;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, args.pollMs));
    last = await snapshot(args.url);
    log(`poll: ${describeSnap(last)}`);
    maybeSoftPass(`stopped waiting after ${probes.length} Cloudflare 403 response(s); not polling for a deploy`);
    if (deployDetected(initial, last, args, startedAt)) {
      await new Promise((r) => setTimeout(r, Math.min(10_000, args.pollMs)));
      const stable = await snapshot(args.url);
      log(`stable: ${describeSnap(stable)}`);
      maybeSoftPass(`stopped waiting after ${probes.length} Cloudflare 403 response(s); not polling for a deploy`);
      if (stable.homeStatus !== 200) {
        log("deploy probe saw a non-200 homepage; continuing to poll");
        continue;
      }
      return;
    }
  }
  // Final accept: version endpoint appeared, or builtAt is after the commit.
  if (deployDetected(initial, last, args, startedAt) && last.homeStatus === 200) {
    log("deploy confirmed at timeout boundary");
    return;
  }
  fail(
    `timed out after ${args.timeoutMs}ms waiting for a new deploy. last: ${describeSnap(last)}. ` +
      `If EasyDeploy is still rolling out, re-run with --wait-for-deploy.`,
  );
}

async function checkHomeAndImages(base: string): Promise<void> {
  const home = await probedFetch(base, { redirect: "manual", headers: { accept: "text/html" } });
  if (home.status !== 200) {
    // If GitHub-hosted IPs are blocked, confirm every gallery path is also a
    // Cloudflare 403 before soft-passing; any other status still fails.
    if (softFailCf403 && allProbesAreCloudflare403(probes)) {
      for (const path of screenPaths()) {
        try {
          await probedFetch(`${base}${path}`, { redirect: "manual" });
        } catch {
          /* status 0 already recorded */
        }
      }
    }
    fail(`GET / returned ${home.status}`);
  }
  const ctype = home.headers.get("content-type") || "";
  if (!ctype.includes("text/html")) fail(`GET / content-type was ${ctype || "(empty)"}, expected text/html`);
  log("GET / -> 200 text/html");

  const errors: string[] = [];
  for (const path of screenPaths()) {
    const res = await probedFetch(`${base}${path}`, { redirect: "manual" });
    const type = res.headers.get("content-type") || "";
    if (res.status !== 200) {
      errors.push(`${path} -> ${res.status}`);
      continue;
    }
    if (!type.includes("image/webp")) {
      errors.push(`${path} -> 200 content-type ${type || "(empty)"}, expected image/webp`);
    } else {
      log(`GET ${path} -> 200 image/webp`);
    }
  }
  if (errors.length) fail(`gallery images:\n  ${errors.join("\n  ")}`);
}

async function checkPages(base: string): Promise<void> {
  const origin = new URL(base).origin;
  const executablePath = process.env.PLAYWRIGHT_CHROME_PATH || undefined;
  const channel = !executablePath && process.env.PLAYWRIGHT_CHANNEL ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await chromium.launch({ headless: true, executablePath, channel });
  const errors: string[] = [];
  try {
    for (const path of PATHS) {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        userAgent:
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 TWAZ-smoke/1.0",
      });
      const pageErrors: string[] = [];
      page.on("console", (msg) => {
        const text = msg.text();
        const type = msg.type();
        const csp = /content security policy|refused to /i.test(text);
        if (type === "error" || csp) {
          pageErrors.push(`console ${type}: ${text}`);
        }
      });
      page.on("pageerror", (err) => {
        pageErrors.push(`pageerror: ${err.message}`);
      });
      page.on("requestfailed", (req) => {
        const url = req.url();
        if (isIgnored(url, origin)) return;
        const failure = req.failure()?.errorText || "requestfailed";
        // Next.js App Router aborts RSC prefetches (`?_rsc=`) when the page settles or a link is no longer needed.
        if (failure === "net::ERR_ABORTED") {
          if (req.resourceType() === "document") return;
          try {
            if (new URL(url).searchParams.has("_rsc")) return;
          } catch {
            /* fall through */
          }
        }
        pageErrors.push(`requestfailed ${req.resourceType()} ${url} ${failure}`);
      });
      page.on("response", (res) => {
        const url = res.url();
        if (isIgnored(url, origin)) return;
        const status = res.status();
        if (status >= 400) {
          const type = res.request().resourceType();
          pageErrors.push(`HTTP ${status} ${type} ${url}`);
        }
      });

      const target = `${base}${path}`;
      const res = await page.goto(target, { waitUntil: "networkidle", timeout: 45_000 });
      if (!res) {
        pageErrors.push(`no response for ${target}`);
      } else if (res.status() !== 200) {
        pageErrors.push(`${path} navigated to HTTP ${res.status()}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
      const imgs = await imageResults(page);
      for (const img of imgs) {
        if (!img.decoded) {
          pageErrors.push(`undecoded img src=${img.src} complete=${img.complete} naturalWidth=${img.naturalWidth}`);
        }
      }
      if (imgs.length === 0 && path === "/") {
        pageErrors.push("landing page has no <img> elements");
      }
      if (pageErrors.length) {
        errors.push(`${path}:\n    ${pageErrors.join("\n    ")}`);
      } else {
        log(`playwright ${path} -> 200, 0 console/page/request errors, ${imgs.length} img(s) decoded`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  if (errors.length) fail(`browser checks:\n  ${errors.join("\n  ")}`);
}

async function imageResults(page: Page): Promise<{ src: string; complete: boolean; naturalWidth: number; decoded: boolean }[]> {
  return page.$$eval("img", (els) =>
    els.map((el) => {
      const img = el as HTMLImageElement;
      return {
        src: img.currentSrc || img.src,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        decoded: img.complete && img.naturalWidth > 0,
      };
    }),
  );
}

async function main() {
  const args = parseArgs();
  softFailCf403 = args.softFailCf403;
  log(`smoke target ${args.url}${args.softFailCf403 ? " (soft-fail Cloudflare 403 enabled)" : ""}`);
  if (args.waitForDeploy) await waitForDeploy(args);
  await checkHomeAndImages(args.url);
  if (!args.skipBrowser) await checkPages(args.url);
  log("OK: prod smoke passed");
}

main().catch((err: unknown) => {
  fail(err instanceof Error ? err.stack || err.message : String(err));
});
