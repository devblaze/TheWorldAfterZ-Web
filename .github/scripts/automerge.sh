#!/usr/bin/env bash
# Enable GitHub rebase auto-merge when a PR is reviewed (approving review or
# the `automerge` label) and the required CI checks are green on the exact head.
# After auto-merge is enabled, poll until the PR is merged, then
# workflow_dispatch CI and prod-smoke on main. GITHUB_TOKEN merge pushes do not
# start those workflows; workflow_dispatch does.
# Never force-pushes, never squashes, never merges a draft, a fork, or a PR whose head moved.
# This script must only be run from a default-branch checkout, never from PR code.
set -euo pipefail

REPO="${REPO:?}"
REQUIRED_CHECKS="${REQUIRED_CHECKS:-lint typecheck unit build integration}"
LABEL="${AUTOMERGE_LABEL:-automerge}"
MERGE_WAIT_TIMEOUT_SEC="${MERGE_WAIT_TIMEOUT_SEC:-1200}"
MERGE_WAIT_POLL_SEC="${MERGE_WAIT_POLL_SEC:-10}"
DEFAULT_BRANCH="${DEFAULT_BRANCH:-main}"
CI_WORKFLOW="${CI_WORKFLOW:-ci.yml}"
SMOKE_WORKFLOW="${SMOKE_WORKFLOW:-prod-smoke.yml}"

if [[ -n "${PR_NUMBER:-}" && ! "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "error: PR_NUMBER is not a positive integer" >&2
  exit 1
fi
if [[ -n "${HEAD_SHA:-}" && ! "$HEAD_SHA" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "error: HEAD_SHA is not a 40-char hex commit" >&2
  exit 1
fi
if [[ -n "${HEAD_REPO:-}" && "$HEAD_REPO" != "$REPO" ]]; then
  echo "skip: fork PR ($HEAD_REPO != $REPO)"
  exit 0
fi
if [[ ! "$MERGE_WAIT_TIMEOUT_SEC" =~ ^[0-9]+$ || ! "$MERGE_WAIT_POLL_SEC" =~ ^[0-9]+$ ]]; then
  echo "error: MERGE_WAIT_TIMEOUT_SEC and MERGE_WAIT_POLL_SEC must be integers" >&2
  exit 1
fi

notice() {
  echo "notice: $*"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '%s\n' "$*" >> "$GITHUB_STEP_SUMMARY"
  fi
}

pr_numbers() {
  if [[ -n "${PR_NUMBER:-}" ]]; then
    echo "$PR_NUMBER"
    return
  fi
  if [[ -n "${HEAD_SHA:-}" ]]; then
    gh pr list -R "$REPO" --state open --base main --search "$HEAD_SHA" --json number,headRefOid \
      | jq -r --arg sha "$HEAD_SHA" '.[] | select(.headRefOid == $sha) | .number'
    return
  fi
  echo "error: set PR_NUMBER or HEAD_SHA" >&2
  exit 1
}

check_required() {
  local sha="$1"
  if [[ ! "$sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    echo "error: unexpected sha $sha" >&2
    return 2
  fi
  local pending=0
  local failed=0
  local missing=0
  # Combined check-runs can paginate; 100 is enough for this repo.
  local runs
  runs="$(gh api "repos/$REPO/commits/$sha/check-runs?per_page=100" --jq '.check_runs')"
  local name
  for name in $REQUIRED_CHECKS; do
    local latest status conclusion
    latest="$(jq -r --arg n "$name" '[.[] | select(.name == $n)] | sort_by(.started_at) | last | if . then "\(.status) \(.conclusion // "")" else empty end' <<<"$runs")"
    if [[ -z "$latest" ]]; then
      echo "check missing: $name"
      missing=1
      continue
    fi
    read -r status conclusion <<<"$latest"
    if [[ "$status" != "completed" ]]; then
      echo "check pending: $name ($status)"
      pending=1
    elif [[ "$conclusion" != "success" ]]; then
      echo "check failed: $name ($conclusion)"
      failed=1
    else
      echo "check ok: $name ($conclusion)"
    fi
  done
  if [[ $failed -ne 0 ]]; then
    return 2
  fi
  if [[ $pending -ne 0 || $missing -ne 0 ]]; then
    return 1
  fi
  return 0
}

has_trigger() {
  local pr="$1"
  local view
  view="$(gh pr view "$pr" -R "$REPO" --json labels,reviews,reviewDecision)"
  local has_label
  has_label="$(jq -r --arg l "$LABEL" '[.labels[].name] | index($l) != null' <<<"$view")"
  if [[ "$has_label" == "true" ]]; then
    echo "trigger: label $LABEL"
    return 0
  fi
  # An approving review that has not been dismissed. reviewDecision is APPROVED
  # only when GitHub still considers the approval valid.
  local decision
  decision="$(jq -r '.reviewDecision // ""' <<<"$view")"
  if [[ "$decision" == "APPROVED" ]]; then
    echo "trigger: approving review"
    return 0
  fi
  echo "skip: no $LABEL label and no approving review"
  return 1
}

# True if a CI or prod-smoke run already exists for this merge commit (push or
# a workflow_dispatch already sent by a sibling automerge job).
# Returns 0 if a run exists, 1 if none exist, 2 if the lookup failed.
# gh api --jq does not accept jq's --arg, so this pipes to jq instead.
has_workflow_run() {
  local workflow_name="$1"
  local sha="$2"
  if [[ ! "$sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    echo "warning: cannot look up $workflow_name runs: unexpected sha $sha" >&2
    return 2
  fi
  local raw status count
  set +e
  raw="$(gh api "repos/$REPO/actions/runs?head_sha=${sha}&per_page=50")"
  status=$?
  set -e
  if [[ $status -ne 0 ]]; then
    echo "warning: failed to list $workflow_name runs for $sha (gh api exit $status); will dispatch anyway" >&2
    return 2
  fi
  set +e
  count="$(jq --arg n "$workflow_name" '[.workflow_runs[] | select(.name == $n)] | length' <<<"$raw")"
  status=$?
  set -e
  if [[ $status -ne 0 || ! "$count" =~ ^[0-9]+$ ]]; then
    echo "warning: unexpected run count for $workflow_name on $sha (jq exit $status, count=${count:-empty}); will dispatch anyway" >&2
    return 2
  fi
  [[ "$count" -gt 0 ]]
}

dispatch_workflow() {
  local file="$1"
  local name="$2"
  local sha="$3"
  shift 3
  local lookup=0
  set +e
  has_workflow_run "$name" "$sha"
  lookup=$?
  set -e
  if [[ $lookup -eq 0 ]]; then
    echo "skip dispatch $file: a $name run already exists for $sha"
    return 0
  fi
  if [[ $lookup -ne 1 ]]; then
    echo "warning: run lookup for $name on $sha failed (exit $lookup); dispatching anyway"
  fi
  echo "dispatching $file on $DEFAULT_BRANCH for merge $sha"
  if ! gh workflow run "$file" -R "$REPO" --ref "$DEFAULT_BRANCH" "$@"; then
    echo "error: failed to dispatch $file for $sha" >&2
    return 1
  fi
  return 0
}

dispatch_post_merge() {
  local pr="$1"
  local merge_sha="$2"
  if [[ ! "$merge_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    echo "error: merge commit SHA is not a 40-char hex commit" >&2
    return 1
  fi
  echo "PR $pr merged as $merge_sha; dispatching CI and prod-smoke on $DEFAULT_BRANCH"
  # Always attempt both dispatches; a lookup or dispatch failure on one must
  # not skip the other.
  local rc=0
  dispatch_workflow "$CI_WORKFLOW" "CI" "$merge_sha" || rc=1
  dispatch_workflow "$SMOKE_WORKFLOW" "prod-smoke" "$merge_sha" -f wait_for_deploy=true || rc=1
  # Let GitHub register the dispatched runs so a queued sibling automerge job
  # for this PR sees them and does not dispatch twice.
  sleep 5
  return "$rc"
}

# Poll until the PR is merged, then dispatch. Exit 0 with a notice if it stays
# open / auto-merge-pending until timeout, or if it is closed without merging.
wait_for_merge_and_dispatch() {
  local pr="$1"
  local deadline=$((SECONDS + MERGE_WAIT_TIMEOUT_SEC))
  local first=1

  while true; do
    local view state merge_sha auto_method
    view="$(gh pr view "$pr" -R "$REPO" --json state,mergeCommit,autoMergeRequest,url)"
    state="$(jq -r '.state' <<<"$view")"
    merge_sha="$(jq -r '.mergeCommit.oid // empty' <<<"$view")"
    auto_method="$(jq -r '.autoMergeRequest.mergeMethod // empty' <<<"$view")"

    if [[ "$state" == "MERGED" ]]; then
      if [[ -z "$merge_sha" ]]; then
        notice "PR $pr is merged but has no merge commit SHA yet; not dispatching"
        return 0
      fi
      dispatch_post_merge "$pr" "$merge_sha"
      return 0
    fi

    if [[ "$state" != "OPEN" ]]; then
      notice "PR $pr was closed without merging; not dispatching CI or prod-smoke"
      return 0
    fi

    if (( SECONDS >= deadline )); then
      if [[ -n "$auto_method" ]]; then
        notice "timed out after ${MERGE_WAIT_TIMEOUT_SEC}s waiting for PR $pr to merge (auto-merge still pending: $auto_method); not dispatching CI or prod-smoke"
      else
        notice "timed out after ${MERGE_WAIT_TIMEOUT_SEC}s waiting for PR $pr to merge (still open); not dispatching CI or prod-smoke"
      fi
      return 0
    fi

    if [[ $first -eq 1 ]]; then
      echo "waiting up to ${MERGE_WAIT_TIMEOUT_SEC}s for PR $pr to merge (auto-merge=${auto_method:-none})"
      first=0
    fi
    sleep "$MERGE_WAIT_POLL_SEC"
  done
}

merge_one() {
  local pr="$1"
  if [[ ! "$pr" =~ ^[0-9]+$ ]]; then
    echo "error: unexpected PR number $pr" >&2
    return 1
  fi
  local view
  view="$(gh pr view "$pr" -R "$REPO" --json number,isDraft,state,baseRefName,headRefOid,url,isCrossRepository,headRepositoryOwner,mergeCommit)"
  local state draft base sha url cross owner merge_sha
  state="$(jq -r '.state' <<<"$view")"
  draft="$(jq -r '.isDraft' <<<"$view")"
  base="$(jq -r '.baseRefName' <<<"$view")"
  sha="$(jq -r '.headRefOid' <<<"$view")"
  url="$(jq -r '.url' <<<"$view")"
  cross="$(jq -r '.isCrossRepository' <<<"$view")"
  owner="$(jq -r '.headRepositoryOwner.login // ""' <<<"$view")"
  merge_sha="$(jq -r '.mergeCommit.oid // empty' <<<"$view")"

  if [[ "$cross" == "true" ]]; then
    echo "skip $url: fork PR (isCrossRepository, head owner $owner)"
    return 0
  fi
  # If this run did not enable auto-merge but the PR is already merged (a
  # sibling job, or a previous attempt), still dispatch if no runs exist yet.
  if [[ "$state" == "MERGED" ]]; then
    if [[ -n "$merge_sha" ]]; then
      echo "$url already merged as $merge_sha; checking whether CI and prod-smoke need a dispatch"
      dispatch_post_merge "$pr" "$merge_sha"
    else
      notice "PR $pr is merged but has no merge commit SHA; not dispatching"
    fi
    return 0
  fi
  if [[ "$state" != "OPEN" ]]; then
    echo "skip $url: state $state"
    return 0
  fi
  if [[ "$draft" == "true" ]]; then
    echo "skip $url: draft"
    return 0
  fi
  if [[ "$base" != "main" ]]; then
    echo "skip $url: base is $base, not main"
    return 0
  fi
  if [[ -n "${HEAD_SHA:-}" && "$sha" != "$HEAD_SHA" ]]; then
    echo "skip $url: head moved (expected $HEAD_SHA, now $sha)"
    return 0
  fi

  if ! has_trigger "$pr"; then
    return 0
  fi

  set +e
  check_required "$sha"
  local cr=$?
  set -e
  if [[ $cr -eq 2 ]]; then
    echo "skip $url: required checks failed on $sha"
    return 0
  fi
  if [[ $cr -ne 0 ]]; then
    echo "skip $url: required checks not yet green on $sha"
    return 0
  fi

  echo "enabling rebase auto-merge for $url at $sha"
  # --auto waits for GitHub's required reviews/checks if branch protection is on.
  # We already verified our named checks on this exact SHA. --rebase, never squash.
  # --match-head-commit refuses to merge if the head moved.
  if gh pr merge "$pr" -R "$REPO" --auto --rebase --match-head-commit "$sha"; then
    echo "auto-merge enabled (or already merged) for $url"
    wait_for_merge_and_dispatch "$pr"
  else
    echo "gh pr merge --auto failed for $url" >&2
    return 1
  fi
}

found=0
while read -r pr; do
  [[ -z "$pr" ]] && continue
  found=1
  merge_one "$pr"
done < <(pr_numbers)

if [[ $found -eq 0 ]]; then
  echo "no open same-repo PR on main matching this event"
fi
