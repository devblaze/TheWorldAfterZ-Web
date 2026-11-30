# CI/CD for the player website

Nick's standing rule (30 Nov 2026, 15:03 Europe/Athens): website PRs no longer need a per-deploy go. Once required CI is green on the exact head and Lead Developer or Web Developer has reviewed the PR, merge it (rebase or fast-forward) and let EasyDeploy auto-deploy `main` to https://theworldafterz.ncatechsolutions.org.

Never force-push `main`. Never squash-merge onto `main`. Do not change EasyDeploy env or volumes as part of this pipeline.

## Required GitHub Actions checks

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every pull request and every push to `main`. The job names below are the required status checks:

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
   - add the `automerge` label, **or**
   - submit an approving GitHub review (if CI later re-runs, or add the label if CI is already green).
4. [`.github/workflows/automerge.yml`](../.github/workflows/automerge.yml) then enables GitHub native auto-merge with **rebase only**. If the head is already green and up to date, GitHub fast-forwards `main`. If `main` has moved, GitHub rebases and waits for the required checks on the new head.

Triggers are `workflow_run` (after `CI` succeeds on a non-`main` branch) and `pull_request_target` (`labeled`, `unlabeled`, `reopened`, `ready_for_review`). Both run the workflow file from the default branch, check out only that branch (`persist-credentials: false`), and run [`.github/scripts/automerge.sh`](../.github/scripts/automerge.sh) from that checkout — never from the PR. Forks are rejected. If you approve after CI is already green, add the `automerge` label (a review event alone does not re-run this workflow).

Do not squash. Do not force-push. If the head moves after the workflow starts, `--match-head-commit` refuses the merge and the workflow retries on the next event.

This first CI/CD PR should be merged **manually** (`gh pr merge --rebase --match-head-commit <sha>`) after review, because it introduces the pipeline and the required-check names. Do not put the `automerge` label on it. Until this PR is merged, `workflow_run` / `pull_request_target` still use whatever is on `main`, so the new Auto-merge workflow is not exercised on this PR.

## Post-deploy prod smoke

[`.github/workflows/prod-smoke.yml`](../.github/workflows/prod-smoke.yml) runs:

- after every push to `main` (waits for EasyDeploy to roll out the new image, up to 15 minutes);
- on `workflow_dispatch` (optional wait);
- twice a day on a schedule (checks current prod, no wait).

The script is [scripts/smoke-prod.ts](../scripts/smoke-prod.ts) and can be run locally:

```bash
npx playwright install chromium
npm run smoke:prod
npm run smoke:prod -- --wait-for-deploy
# optional: --url http://localhost:3000 --skip-browser
# If the Playwright browser cache cannot be installed, use the system Chrome:
# PLAYWRIGHT_CHROME_PATH=/usr/bin/google-chrome npm run smoke:prod
```

It checks that `/` returns 200, that every `/screens/*.webp` path in `src/content/screens.ts` returns 200 `image/webp`, and that headless Chrome can load `/`, `/login`, and `/register` with zero CSP console errors, no failed requests or page errors, and every `<img>` decoded. `/favicon.ico` is ignored (the repo has no favicon).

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
