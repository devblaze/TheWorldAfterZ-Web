#!/usr/bin/env bash
# Enable GitHub rebase auto-merge when a PR is reviewed (approving review or
# the `automerge` label) and the required CI checks are green on the exact head.
# Never force-pushes, never squashes, never merges a draft, a fork, or a PR whose head moved.
# This script must only be run from a default-branch checkout, never from PR code.
set -euo pipefail

REPO="${REPO:?}"
REQUIRED_CHECKS="${REQUIRED_CHECKS:-lint typecheck unit build integration}"
LABEL="${AUTOMERGE_LABEL:-automerge}"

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

merge_one() {
  local pr="$1"
  if [[ ! "$pr" =~ ^[0-9]+$ ]]; then
    echo "error: unexpected PR number $pr" >&2
    return 1
  fi
  local view
  view="$(gh pr view "$pr" -R "$REPO" --json number,isDraft,state,baseRefName,headRefOid,url,isCrossRepository,headRepositoryOwner)"
  local state draft base sha url cross owner
  state="$(jq -r '.state' <<<"$view")"
  draft="$(jq -r '.isDraft' <<<"$view")"
  base="$(jq -r '.baseRefName' <<<"$view")"
  sha="$(jq -r '.headRefOid' <<<"$view")"
  url="$(jq -r '.url' <<<"$view")"
  cross="$(jq -r '.isCrossRepository' <<<"$view")"
  owner="$(jq -r '.headRepositoryOwner.login // ""' <<<"$view")"

  if [[ "$cross" == "true" ]]; then
    echo "skip $url: fork PR (isCrossRepository, head owner $owner)"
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
