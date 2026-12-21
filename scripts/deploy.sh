#!/usr/bin/env bash
# Deploy the CI-built image of the current main commit on this host. Nothing is built here.
#
#   ./scripts/deploy.sh                    git pull, deploy origin/main's image
#   ./scripts/deploy.sh --wait             same, but wait (up to 20 min) for CI to publish it
#   ./scripts/deploy.sh --no-pull          deploy the checked-out HEAD without git pull
#   ./scripts/deploy.sh --rollback [tag]   put a rollback image back (default: the newest)
#
# Steps: git pull → find ghcr.io/<owner>/fjader:sha-<HEAD> (CI publishes it for every app change
# on main) → pull it → tag the running image fjader:rollback-deploy-<time> (the newest 5 are
# kept) → tag the new one fjader:latest → docker compose up -d → wait for /healthz to report the
# commit's build id → run scripts/check-deploy.ts from the image against FJADER_URL. If either
# check fails, the previous image is put back and the script exits non-zero.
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
	-h | --help) sed -n '2,16p' "$0"; exit 0 ;;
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

# A value from .env (the environment wins), without running the file as a script.
env_value() {
	local value
	value=$(grep -E "^$1=" .env | tail -1 | cut -d= -f2-) || true
	value=${value%\"}
	value=${value#\"}
	value=${value%\'}
	value=${value#\'}
	printf '%s' "$value"
}
FJADER_PORT=${FJADER_PORT:-$(env_value FJADER_PORT)}
FJADER_URL=${FJADER_URL:-$(env_value FJADER_URL)}
[[ "$FJADER_PORT" =~ ^[0-9]+$ ]] || die "set FJADER_PORT in .env"
HEALTH_URL=http://127.0.0.1:$FJADER_PORT/healthz

# The build id an image serves (CI sets it as a label).
build_id_of() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null || true; }

health() { # expected build id (empty: any)
	say "waiting for $HEALTH_URL${1:+ to report $1}"
	local body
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
	local url=${FJADER_URL:-http://localhost:$FJADER_PORT}
	say "checking $url"
	docker run --rm --network host --read-only --cpus=0.5 --memory=256m --pids-limit=64 \
		--entrypoint bun "$LOCAL" scripts/check-deploy.ts --build-id "$1" "$url"
}

switch_to() { # rollback tag
	docker tag "$NAME:$1" "$LOCAL"
	up && health "$(build_id_of "$LOCAL")"
}

if [ -n "$rollback" ]; then
	if [ "$rollback" = latest-rollback ]; then
		rollback=$(docker image ls "$NAME" --format '{{.Tag}}' | grep '^rollback-deploy-' | sort -r | head -1 || true)
		[ -n "$rollback" ] || die "no rollback-deploy-* image found; pass a tag (docker image ls $NAME)"
	fi
	rollback=${rollback#"$NAME":}
	docker image inspect "$NAME:$rollback" >/dev/null 2>&1 || die "no image $NAME:$rollback"
	say "rolling back to $NAME:$rollback"
	switch_to "$rollback" || die "rollback is not healthy"
	printf '\033[32mrolled back to %s:%s\033[0m\n' "$NAME" "$rollback"
	exit 0
fi

if [ "$git_pull" = 1 ]; then
	[ "$(git branch --show-current)" = main ] || die "checkout is on $(git branch --show-current), not main"
	git diff --quiet HEAD || die "tracked files have local changes"
	say "git pull"
	git pull --ff-only -q
fi
sha=$(git rev-parse HEAD)
build_id=${sha:0:7}
remote="$REPO:sha-$sha"
say "deploying $(git log -1 --format='%h %s')"

if ! docker buildx imagetools inspect "$remote" >/dev/null 2>&1; then
	if [ "$wait_ci" = 0 ]; then
		echo "No image for $build_id yet. CI is still running or failed, the commit changed only docs, or you are not logged in to ghcr.io:"
		gh run list --workflow ci.yml --commit "$sha" --limit 1 2>/dev/null || true
		die "retry with --wait, or check the run above"
	fi
	say "waiting for CI to publish $remote"
	for i in $(seq 1 "$CI_TRIES"); do
		docker buildx imagetools inspect "$remote" >/dev/null 2>&1 && break
		[ "$i" = "$CI_TRIES" ] && die "timed out waiting for $remote"
		sleep "$CI_INTERVAL"
	done
fi

say "pull"
docker pull -q "$remote"

running=$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || true)
stamp=$(date +%Y%m%d-%H%M%S)
if [ -n "$running" ]; then
	say "rollback tag $NAME:rollback-deploy-$stamp"
	docker tag "$running" "$NAME:rollback-deploy-$stamp"
	docker image ls "$NAME" --format '{{.Tag}}' | grep '^rollback-deploy-' | sort -r |
		tail -n +$((KEEP_ROLLBACKS + 1)) | sed "s/^/$NAME:/" | xargs -r docker image rm -f >/dev/null || true
fi

docker tag "$remote" "$LOCAL"
docker image rm "$remote" >/dev/null # untag only; the image stays as $LOCAL
say "docker compose up -d"

if up && health "$build_id" && check_site "$build_id"; then
	printf '\033[32mdeployed %s\033[0m\n' "$(git log -1 --format='%h %s')"
	if [ -n "$running" ]; then echo "rollback: ./scripts/deploy.sh --rollback rollback-deploy-$stamp"; fi
	exit 0
fi

[ -n "$running" ] || die "the new container failed its checks, and there was no earlier image to roll back to"
say "deploy of $build_id failed: rolling back to $NAME:rollback-deploy-$stamp"
if switch_to "rollback-deploy-$stamp"; then
	die "deploy of $build_id failed its checks; rolled back to $NAME:rollback-deploy-$stamp"
fi
echo "rollback: ./scripts/deploy.sh --rollback rollback-deploy-$stamp" >&2
die "deploy of $build_id failed its checks, and the rollback is not healthy either"
