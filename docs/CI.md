# CI/CD for the player website

Nick's standing rule (30 Nov 2026, 15:03 Europe/Athens): website PRs no longer need a per-deploy go. Once required CI is green on the exact head and Lead Developer or Web Developer has reviewed the PR, merge it (rebase or fast-forward) and let EasyDeploy auto-deploy `main` to https://theworldafterz.ncatechsolutions.org.

Never force-push `main`. Never squash-merge onto `main`. Do not change EasyDeploy env or volumes as part of this pipeline.

## Required GitHub Actions checks

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every pull request, every push to `main`, and `workflow_dispatch` (used by Auto-merge after a `GITHUB_TOKEN` merge). The job names below are the required status checks:

| Check | Command |
|---|---|
| `lint` | `npm run lint` |
| `typecheck` | `npx prisma validate` and `npm run typecheck` (`tsc --noEmit`) |
| `unit` | `npm test` |
| `build` | `npm run build` (`next build`) |
| `integration` | `npx prisma migrate deploy` and `npm run test:integration` against a `postgres:16` service (`TZ=UTC`) |

Node 24, to match the production Dockerfile. All env values in the workflow are CI dummies; never put real secrets in the workflow files.

The existing Gitea workflow [`.gitea/workflows/ci.yml`](../.gitea/workflows/ci.yml) still runs the same steps as a single job on the Gitea mirror. It is not a required GitHub check and was left unchanged.

## How to merge (auto-merge)

1. Open a ready (not draft) PR against `main` from this repository (forks are never auto-merged).
2. Wait until `lint`, `typecheck`, `unit`, `build`, and `integration` are green on that exact head SHA.
3. After Lead Developer or Web Developer has reviewed:
   - add the `automerge` label (before or after CI finishes: both work, see the trigger note below), **or**
   - submit an approving GitHub review (it only takes effect when CI completes afterwards, for example a rerun; if CI is already green, add the label instead).
4. [`.github/workflows/automerge.yml`](../.github/workflows/automerge.yml) then enables GitHub native auto-merge with **rebase only**. If the head is already green and up to date, GitHub rebases (or fast-forwards) onto `main`. If `main` has moved, GitHub rebases and waits for the required checks on the new head.
5. A merge performed with `GITHUB_TOKEN` does not start push-triggered workflows (GitHub's documented limitation; Lead: no extra GitHub App or PAT). After auto-merge is enabled, the same trusted job polls the PR for up to 20 minutes. Once it is merged, it `workflow_dispatch`es `ci.yml` and `prod-smoke.yml` on `main` (`prod-smoke` with `wait_for_deploy=true`). If the PR is still open or auto-merge is still pending at timeout, or if it is closed without merging, the job exits 0 with a notice and does not dispatch. Dispatch is skipped when a CI or prod-smoke run already exists for the merge commit, and automerge jobs for the same PR share a concurrency group so overlapping CI completions on the same PR do not both dispatch.

The only trigger is `workflow_run`: when `CI` completes successfully for a same-repo `pull_request` run on a non-`main` branch. There is no `pull_request_target` trigger. Since 2 December 2026 GitHub fails `pull_request_target` at startup ("Startup failure") in public repositories without an Actions policy for it (runs 47434331934, 47438110253 and 47441015513), and this repo does not depend on a repository setting.

**Label flow.** `ci.yml` runs on `pull_request` types `opened`, `synchronize`, `reopened`, `ready_for_review` and `labeled`. Adding the `automerge` label therefore starts a fresh CI run on the head (adding any other label does too; it is a full rerun, the five required jobs are not skipped, so branch protection and the automerge check always see all five names on the head). When that run succeeds, `workflow_run` starts Auto-merge, which reads the labels and reviews through the API, checks the five required checks on the exact head SHA, and enables rebase auto-merge. So the label works whether it is added before CI finishes (both runs finish; CI has no concurrency group, so a run on the same head is never cancelled) or after CI is green (the label starts a rerun, which takes a few minutes). Re-running a green CI run by hand has the same effect. Removing a label does not run CI.

**Overlapping CI runs.** `ci.yml` deliberately has no `concurrency` block: a cancelled required check would block auto-merge, and even `cancel-in-progress: false` lets GitHub cancel a queued run when a newer one queues in the same group. When several CI runs exist on one head (label + rerun, or a push plus a label), all of them finish and each completion starts Auto-merge. `automerge.sh` takes, per required check name, the most recently started check run on the exact head SHA: if it is still running, the job exits as pending and the later run's completion re-triggers it; a duplicate success is fine; a newer failure blocks. A new push to the PR leaves the old head's run going (harmless; it is for a different SHA and is ignored).

The workflow runs from the default branch's copy, checks out only that branch (`persist-credentials: false`), and runs [`.github/scripts/automerge.sh`](../.github/scripts/automerge.sh) from that checkout, never from the PR; it never executes PR code. Forks are rejected (head repository must equal this repository, and the script re-checks `isCrossRepository`). The script only acts if the PR head SHA still equals the SHA of the CI run, and merges with `--match-head-commit`. The job's token is unchanged: `contents: write`, `pull-requests: write`, `checks: read`, and `actions: write` (the last is only for the post-merge dispatches).

Do not squash. Do not force-push. If the head moves after the workflow starts, `--match-head-commit` refuses the merge and the workflow retries on the next event.

The pipeline landed on `main` in [PR #20](https://github.com/devblaze/TheWorldAfterZ-Web/pull/20). Subsequent website PRs can use the `automerge` label after review once the required checks are green. A PR that itself changes `.github/workflows/automerge.yml` still runs the copy already on `main`, so its own merge will not exercise the new automerge behavior; verify the dispatch path with a tiny follow-up (for example a docs-only PR) through the label flow after this change is on `main`.

The post-merge workflow_dispatch path for CI and prod-smoke was verified on 30 November 2026 (Europe/Athens).
The `automerge` label-before-CI path (label added while CI is still running, no manual rerun) was verified on 5 December 2026 (Europe/Athens).
The `automerge` label-after-CI path (label added after CI is green, no manual rerun) was verified on 5 December 2026 (Europe/Athens).

## Post-deploy prod smoke

[`.github/workflows/prod-smoke.yml`](../.github/workflows/prod-smoke.yml) runs:

- after every push to `main` (waits for EasyDeploy to roll out the new image, up to 15 minutes);
- on `workflow_dispatch` (optional wait; Auto-merge dispatches this with `wait_for_deploy=true` after a `GITHUB_TOKEN` merge, because that merge push does not start push-triggered workflows);
- twice a day on a schedule (checks current prod, no wait).

Triggers are `push` to `main`, `schedule`, and `workflow_dispatch` only. Never add a `pull_request` trigger. Permissions are `contents: read`. No secrets are required. A `workflow_dispatch` run pins `EXPECTED_SHA` and `COMMIT_TIME` to the checked-out `main` commit (the SHA passed as `--ref main`) so deploy-wait behaves like a push.

### Runner (Cloudflare blocks GitHub-hosted IPs)

Cloudflare returns HTTP 403 to GitHub Actions IPs, so a useful smoke has to run from a machine in Nick's network. The job uses:

```yaml
runs-on: ${{ vars.SMOKE_RUNNER_LABELS && fromJSON(vars.SMOKE_RUNNER_LABELS) || 'ubuntu-latest' }}
```

Until `SMOKE_RUNNER_LABELS` is set, the workflow stays on `ubuntu-latest`:

- scheduled runs skip and write a job summary: `prod-smoke skipped: no in-network runner; GitHub-hosted IPs are blocked by Cloudflare`;
- push-to-`main` and `workflow_dispatch` still run the script with `SMOKE_SOFT_FAIL_CF_403=1`. If every recorded HTTP response is 403 with a `cf-ray` header or `server: cloudflare`, the job warns, writes a summary, and exits 0. Any other failure (timeouts, non-403 errors, CSP errors once the site is reachable) still fails the job.

Do not change Cloudflare rules without Nick's OK. Lead: there will be no runner on the MSI.

To enable in-network smoke:

1. On a machine in Nick's network **other than the MSI**, install Node 24 and Google Chrome (or Playwright Chromium).
2. Register a GitHub self-hosted runner **for this repository only** (`devblaze/TheWorldAfterZ-Web` → Settings → Actions → Runners → New self-hosted runner). Add the dedicated label `twaz-smoke` so the job never lands on a generic `self-hosted` runner. Typical Linux commands (get the current package URL and a short-lived registration token from that Settings page; never commit or paste the token):

   ```bash
   mkdir ~/actions-runner && cd ~/actions-runner
   # download and extract the runner package shown on the Settings page, then:
   ./config.sh --url https://github.com/devblaze/TheWorldAfterZ-Web --labels twaz-smoke --name twaz-smoke-<host>
   ./run.sh
   ```

3. Set the repository Actions variable `SMOKE_RUNNER_LABELS` to exactly:

   ```text
   ["self-hosted","twaz-smoke"]
   ```

   For example: `gh variable set SMOKE_RUNNER_LABELS --repo devblaze/TheWorldAfterZ-Web --body '["self-hosted","twaz-smoke"]'`.

Once the variable is set, the job runs on that runner, uses the machine's Chrome (`PLAYWRIGHT_CHANNEL=chrome`), and treats 403s as real failures.

This repository is **public**. A pull request could add a workflow with `runs-on: [self-hosted, twaz-smoke]` and run untrusted code on the runner machine. Before registering a runner, set Settings → Actions → Fork pull request workflows to **Require approval for all outside collaborators**. Keep targeting the `twaz-smoke` label to `push` / `schedule` / `workflow_dispatch` workflows only.

### Running the script locally

The script is [scripts/smoke-prod.ts](../scripts/smoke-prod.ts) and can be run locally:

```bash
npx playwright install chromium
npm run smoke:prod
npm run smoke:prod -- --wait-for-deploy
# optional: --url http://localhost:3000 --skip-browser
# If the Playwright browser cache cannot be installed, use the system Chrome:
# PLAYWRIGHT_CHROME_PATH=/usr/bin/google-chrome npm run smoke:prod
# Exercise the GitHub-hosted 403 soft-pass locally:
# npm run smoke:prod -- --soft-fail-cloudflare-403
```

Cloudflare 403 classification lives in [scripts/smoke-prod-lib.ts](../scripts/smoke-prod-lib.ts) and is covered by `tests/smoke-prod-lib.test.ts` (`npm test`).

It checks that `/` returns 200, that every `/screens/*.webp` path in `src/content/screens.ts` returns 200 `image/webp`, and that headless Chrome can load `/`, `/login`, and `/register` with zero CSP console errors, no failed requests or page errors, and every `<img>` decoded. `/favicon.ico` is ignored (favicon and apple-touch-icon requests are browser-internal noise, listed in `IGNORED_PATHS` in `scripts/smoke-prod.ts` alongside `/apple-touch-icon.png` and `/apple-touch-icon-precomposed.png`).

### Deploy signal

The Docker image build writes `.build-id.json` (`sha` + `builtAt`) and copies it into the runner. `GET /api/version` returns that JSON with `Cache-Control: no-store`. It exposes no secrets.

`.git` is dockerignored and EasyDeploy is not configured to pass a Git SHA build-arg (we do not change EasyDeploy env), so `sha` is often `"unknown"`. `builtAt` still changes on every image build. The smoke wait uses `/api/version` when present, and otherwise polls the homepage HTML and `/_next/static` asset hashes until they change and stabilize.

## Branch protection (main)

These settings should be applied on `devblaze/TheWorldAfterZ-Web` for `main` once the CI workflow has run at least once (so the check names exist). Do not loosen anything else.

- Required status checks, strict (branch must be up to date): `lint`, `typecheck`, `unit`, `build`, `integration`
- Require linear history
- Do not allow force pushes
- Do not allow deletions of the branch
- Allow rebase merge; auto-merge enabled on the repository
- Default Actions workflow permissions: read and write (needed so `GITHUB_TOKEN` can enable auto-merge). Do **not** allow Actions to approve pull requests.

Required GitHub approving reviews are left off on purpose: Lead and Web Developer often operate through the same GitHub account (`devblaze`), which cannot approve its own PRs. The `automerge` label is the review signal in that case. Nick can add a required review later if distinct GitHub accounts are used.

Repo-level merge buttons for merge-commits and squash may still be visible; linear history on `main` rejects those methods for this branch.
