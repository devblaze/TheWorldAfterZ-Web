#!/usr/bin/env node
// Writes a non-sensitive build identifier for the post-deploy smoke check.
// EasyDeploy does not pass GitHub env, and .git is dockerignored, so `sha` is
// often "unknown". `builtAt` still changes on every image build.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fromGit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

const sha = (
  process.env.GIT_SHA ||
  process.env.SOURCE_COMMIT ||
  process.env.COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  fromGit() ||
  "unknown"
).trim();

const payload = {
  sha: sha || "unknown",
  builtAt: new Date().toISOString(),
};

const out = join(root, ".build-id.json");
writeFileSync(out, `${JSON.stringify(payload)}\n`);
console.log(`wrote ${out} sha=${payload.sha} builtAt=${payload.builtAt}`);
