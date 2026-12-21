#!/usr/bin/env bash
# Deploy the CI-built image of the current main commit on this host. Nothing is built here.
#
#   ./scripts/deploy.sh                    git pull, deploy origin/main's image
#   ./scripts/deploy.sh --wait             same, but wait (up to 20 min) for CI to publish it
#   ./scripts/deploy.sh --no-pull          deploy the checked-out HEAD without git pull
#   ./scripts/deploy.sh --rollback [tag]   put a rollback image back (default: the newest)
#
# Steps: git pull → find ghcr.io/<owner>/fjader:sha-<HEAD> (CI publishes it for every app change
# on main; after docs-only commits, the newest commit with an image) → pull it → tag the running
# image fjader:rollback-deploy-<UTC time> (the newest 5 images are kept) → tag the new one
# fjader:latest → docker compose up -d → wait for /healthz to report the commit's build id → run
# scripts/check-deploy.ts from the image against FJADER_URL. If a check fails it prints the
# rollback command and exits non-zero; it does not roll back by itself.
# Settings: .env next to compose.yaml (FJADER_PORT, FJADER_URL; see .env.example).
# One-time: `docker login ghcr.io` if the package is private. There is no database to snapshot:
# writers' data lives only in their browsers.
set -euo pipefail
cd "$(dirname "$0")/.."

# ghcr.io/<owner>/<repo> from the origin remote (override with FJADER_IMAGE).
origin=$(git remote get-url origin 2>/dev/null || true)
slug=$(printf '%s' "$origin" | sed -E 's#^.*github\.com[:/]##; s#\.git$##' | tr '[:upper:]' '[:lower:]')
REPO=${FJADER_IMAGE:-ghcr.io/$slug}
NAME=fjader
LOCAL=$NAME:latest
CONTAINER=fjader
KEEP_ROLLBACKS=5
# How far back to look for an image when the newest commits changed only docs.
IMAGE_LOOKBACK=15
# Polling: CI image (80 x 15 s = 20 min), health (30 x 2 s = 60 s). Overridable for tests.
CI_TRIES=${DEPLOY_CI_TRIES:-80} CI_INTERVAL=${DEPLOY_CI_INTERVAL:-15}
HEALTH_TRIES=${DEPLOY_HEALTH_TRIES:-30} HEALTH_INTERVAL=${DEPLOY_HEALTH_INTERVAL:-2}

wait_ci=0 git_pull=1 rollback=""
while [ $# -gt 0 ]; do
	case "$1" in
	--wait) wait_ci=1 ;;
	--no-pull) git_pull=0 ;;
	--rollback)
		rollback=latest-rollback
		case "${2:-}" in "" | -*) ;; *) rollback=$2; shift ;; esac
		;;
	-h | --help) sed -n '2,17p' "$0"; exit 0 ;;
	*) echo "unknown option: $1" >&2; exit 2 ;;
	esac
	shift
done

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31mdeploy: %s\033[0m\n' "$*" >&2; exit 1; }

[ -n "${FJADER_IMAGE:-}" ] || [ -n "$slug" ] || die "no origin remote; set FJADER_IMAGE=ghcr.io/<owner>/<repo>"
# Production runs from the main checkout; a worktree would be its own compose project.
[ "$(git rev-parse --git-dir)" = "$(git rev-parse --git-common-dir)" ] || die "run from the main checkout, not a worktree"
[ -f .env ] || die ".env missing: not the production checkout? (install -m 600 .env.example .env)"

# A value from .env (the environment wins), without running the file as a script. Accepts an
# `export ` prefix, quotes, and a trailing `# comment` after an unquoted value.
env_value() {
	local line value
	line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" .env | tail -1) || true
	value=${line#*=}
	case "$value" in
	\"*)
		value=${value#\"}
		value=${value%%\"*}
		;;
	\'*)
		value=${value#\'}
		value=${value%%\'*}
		;;
	*) value=$(printf '%s' "$value" | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//') ;;
	esac
	printf '%s' "$value"
}
FJADER_PORT=${FJADER_PORT:-$(env_value FJADER_PORT)}
FJADER_URL=${FJADER_URL:-$(env_value FJADER_URL)}
[[ "$FJADER_PORT" =~ ^[0-9]+$ ]] || die "set FJADER_PORT in .env"
HEALTH_URL=http://127.0.0.1:$FJADER_PORT/healthz

# The build id an image serves (CI sets it as a label).
build_id_of() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null || true; }
published() { docker buildx imagetools inspect "$REPO:sha-$1" >/dev/null 2>&1; }

health() { # expected build id (empty: any)
	say "waiting for $HEALTH_URL${1:+ to report $1}"
	local body=""
	for _ in $(seq 1 "$HEALTH_TRIES"); do
		if body=$(curl -sf --max-time 3 "$HEALTH_URL" 2>/dev/null) &&
			{ [ -z "$1" ] || grep -q "\"buildId\":\"$1\"" <<<"$body"; }; then
			echo "healthy: $body"
			return 0
		fi
		sleep "$HEALTH_INTERVAL"
	done
	echo "unhealthy: last answer ${body:-none}" >&2
	docker logs --tail 30 "$CONTAINER" >&2 || true
	return 1
}

up() {
	docker compose up -d --no-build --pull never "$NAME"
	# The container must run the image now tagged latest.
	[ "$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null)" = "$(docker image inspect -f '{{.Id}}' "$LOCAL")" ]
}

# scripts/check-deploy.ts from the image (its own dist/), on the host's network so that it reaches
# the address readers use.
check_site() { # expected build id
	local url=${FJADER_URL:-http://127.0.0.1:$FJADER_PORT}
	say "checking $url"
	docker run --rm --network host --read-only --cpus=0.5 --memory=256m --pids-limit=64 \
		--entrypoint bun "$LOCAL" scripts/check-deploy.ts --build-id "$1" "$url"
}

if [ -n "$rollback" ]; then
	if [ "$rollback" = latest-rollback ]; then
		rollback=$(docker image ls "$NAME" --format '{{.Tag}}' | grep '^rollback-deploy-' | sort -r | head -1 || true)
		[ -n "$rollback" ] || die "no rollback-deploy-* image found; pass a tag (docker image ls $NAME)"
	fi
	rollback=${rollback#"$NAME":}
	docker image inspect "$NAME:$rollback" >/dev/null 2>&1 || die "no image $NAME:$rollback"
	say "rolling back to $NAME:$rollback"
	docker tag "$NAME:$rollback" "$LOCAL"
	{ up && health "$(build_id_of "$LOCAL")"; } || die "rollback is not healthy"
	printf '\033[32mrolled back to %s:%s\033[0m\n' "$NAME" "$rollback"
	exit 0
fi

if [ "$git_pull" = 1 ]; then
	[ "$(git branch --show-current)" = main ] || die "checkout is on $(git branch --show-current), not main"
	git diff --quiet HEAD || die "tracked files have local changes"
	say "git pull"
	git pull --ff-only -q
fi
head=$(git rev-parse HEAD)
sha=$head

# A commit that changed only docs has no image. Then deploy the newest commit that has one, if
# everything after it is docs only (the same rule as CI's plan step).
if ! published "$sha"; then
	newest=""
	for c in $(git rev-list --max-count="$IMAGE_LOOKBACK" "$head" | tail -n +2); do
		if published "$c"; then newest=$c; break; fi
	done
	if [ -n "$newest" ] && EVENT=push BEFORE=$newest SHA=$head GITHUB_OUTPUT='' GITHUB_STEP_SUMMARY='' \
		scripts/ci-plan.sh | grep -q '^code=false'; then
		say "${head:0:7} changed only docs; its newest image is ${newest:0:7}"
		sha=$newest
	elif [ "$wait_ci" = 0 ]; then
		echo "No image for ${head:0:7} yet. CI is still running or failed, or you are not logged in to ghcr.io:"
		gh run list --workflow ci.yml --commit "$head" --limit 1 2>/dev/null || true
		die "retry with --wait, or check the run above"
	else
		say "waiting for CI to publish $REPO:sha-$head"
		for i in $(seq 1 "$CI_TRIES"); do
			published "$head" && break
			[ "$i" = "$CI_TRIES" ] && die "timed out waiting for $REPO:sha-$head"
			sleep "$CI_INTERVAL"
		done
	fi
fi
build_id=${sha:0:7}
remote="$REPO:sha-$sha"

running=$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || true)
is_running=$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)
if [ -n "$running" ] && [ "$is_running" = true ] && [ "$(build_id_of "$running")" = "$build_id" ]; then
	printf '\033[32malready running %s\033[0m\n' "$build_id"
	exit 0
fi
say "deploying $(git log -1 --format='%h %s' "$sha")"

say "pull"
docker pull -q "$remote"

# One rollback tag per image: reuse the tag the running image already has.
rollback_tag=""
if [ -n "$running" ]; then
	rollback_tag=$(docker image ls "$NAME" --no-trunc --format '{{.Tag}} {{.ID}}' |
		awk -v id="$running" '$1 ~ /^rollback-deploy-/ && $2 == id { print $1 }' | sort -r | head -1)
	if [ -z "$rollback_tag" ]; then
		rollback_tag=rollback-deploy-$(date -u +%Y%m%d-%H%M%S)
		docker tag "$running" "$NAME:$rollback_tag"
	fi
	say "rollback tag $NAME:$rollback_tag"
	# Keep the rollback tags of the newest five distinct images.
	docker image ls "$NAME" --no-trunc --format '{{.Tag}} {{.ID}}' | grep '^rollback-deploy-' | sort -r |
		awk -v keep="$KEEP_ROLLBACKS" '!($2 in seen) { seen[$2] = 1; n++ } n > keep { print $1 }' |
		sed "s/^/$NAME:/" | xargs -r docker image rm -f >/dev/null || true
fi

docker tag "$remote" "$LOCAL"
docker image rm "$remote" >/dev/null # untag only; the image stays as $LOCAL
say "docker compose up -d"

if up && health "$build_id" && check_site "$build_id"; then
	printf '\033[32mdeployed %s\033[0m\n' "$(git log -1 --format='%h %s' "$sha")"
	if [ -n "$rollback_tag" ]; then echo "rollback: ./scripts/deploy.sh --rollback $rollback_tag"; fi
	exit 0
fi

# No automatic rollback: the caller (a person, or the host's automatic deploy) runs the command.
if [ -n "$rollback_tag" ]; then
	echo "rollback: ./scripts/deploy.sh --rollback $rollback_tag"
	echo "rollback: ./scripts/deploy.sh --rollback $rollback_tag" >&2
fi
die "the new container failed its checks${rollback_tag:+; roll back with the command above}"
