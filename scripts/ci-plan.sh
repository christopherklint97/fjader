#!/usr/bin/env bash
# Decides whether a CI run has any work to do. Writes code=false to $GITHUB_OUTPUT when every
# changed path is documentation (docs/, top-level *.md, LICENSE, spikes/), and code=true
# otherwise, or when in doubt (missing history, an empty diff, a new branch).
# Env: EVENT (pull_request | push), SHA, BEFORE (push only).
set -euo pipefail

docs_only() {
	local f seen=false
	while IFS= read -r f; do
		[ -n "$f" ] || continue
		case "$f" in
		docs/* | spikes/* | LICENSE) ;;
		*/*) return 1 ;;
		*.md) ;;
		*) return 1 ;;
		esac
		seen=true
	done
	$seen
}

changed=""
case "${EVENT:-}" in
pull_request)
	# The pull request's merge commit: parent 1 is the base, so this is exactly the PR's diff.
	changed=$(git diff --no-renames --name-only HEAD^1 HEAD 2>/dev/null) || changed=""
	;;
push)
	if [[ "${BEFORE:-}" =~ ^0*$ ]] || ! git cat-file -e "${BEFORE}^{commit}" 2>/dev/null; then
		changed=""
	else
		changed=$(git diff --no-renames --name-only "$BEFORE" "${SHA:-HEAD}" 2>/dev/null) || changed=""
	fi
	;;
esac

code=true reason="code changed"
if [ -z "$changed" ]; then
	reason="no diff to inspect, running everything"
elif docs_only <<<"$changed"; then
	code=false reason="documentation only"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "code=$code" >>"$GITHUB_OUTPUT"; fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "CI plan: code=$code ($reason)" >>"$GITHUB_STEP_SUMMARY"; fi
echo "code=$code ($reason)"
