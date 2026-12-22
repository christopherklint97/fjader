#!/usr/bin/env bash
# Lab only (removed before merge): times open-project-to-stores and tree-open for three builds on
# one runner, alternating them, with the calibration workload before and after; then the head
# build with an artificial slowdown, and (with PROFILE=1) a CPU profile of the head build.
#   scripts/perf-lab.sh   from the repository root, with lab/base and lab/mid checked out
set -uo pipefail
ROOT=$PWD
ROUNDS=${ROUNDS:-5}
declare -A DIR=([base]=lab/base [mid]=lab/mid [head]=.)

build() {
	(cd "$1" && bun install --frozen-lockfile > /dev/null && FJADER_BUILD_ID=lab bun run build > /dev/null &&
		bun run build:harness > /dev/null) || { echo "build failed in $1"; exit 1; }
}

# Runs one perf file in one build; prints its measurement lines tagged with the build and round.
run() {
	local v=$1 file=$2 tag=$3
	shift 3
	(cd "${DIR[$v]}" && env "$@" bunx playwright test --project=perf-chromium --retries=0 --workers=1 \
		"tests/perf/$file" 2>&1) | grep -E '^(open-project-to-stores|tree-open) \[|PROFILE|TIMELINE|^    |^  [0-9]' |
		sed "s/^/LAB $tag v=$v /"
}

value() { grep -E "LAB $1 v=$2 $3 \[" "$ROOT/lab.log" | sed -E 's/.*: ([0-9.]+) .*/\1/' | sort -n |
	awk '{a[NR]=$1} END {print (NR%2 ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2)}'; }

for v in base mid head; do build "${DIR[$v]}"; done

: > lab.log
bun tests/perf/calibrate.ts before | sed 's/^/LAB /' | tee -a lab.log
for i in $(seq 1 "$ROUNDS"); do
	for v in base mid head; do run "$v" open-project.perf.ts "round=$i" | tee -a lab.log; done
	for v in mid head; do run "$v" tree.perf.ts "round=$i" | tee -a lab.log; done
done
bun tests/perf/calibrate.ts after | sed 's/^/LAB /' | tee -a lab.log

# About 30% more time on each path: a wait of 30% of this runner's own median, inside the span.
open_ms=$(value 'round=[0-9]+' head open-project-to-stores)
tree_ms=$(value 'round=[0-9]+' head tree-open)
slow_open=$(awk "BEGIN {print int($open_ms * 0.3)}")
slow_tree=$(awk "BEGIN {print int($tree_ms * 0.3)}")
echo "LAB medians head: open $open_ms tree $tree_ms; slowdown $slow_open / $slow_tree ms" | tee -a lab.log
for i in 1 2; do
	run head open-project.perf.ts "slow=$i" FJADER_PERF_SLOWDOWN_MS="$slow_open" | tee -a lab.log
	run head tree.perf.ts "slow=$i" FJADER_PERF_SLOWDOWN_MS_TREE="$slow_tree" | tee -a lab.log
done

if [ "${PROFILE:-0}" = 1 ]; then
	# Unminified, so that the profile names functions.
	for v in mid head; do
		(cd "${DIR[$v]}" && FJADER_BUILD_ID=lab bunx vite build --minify false > /dev/null &&
			bun scripts/build-sw.ts > /dev/null)
	done
	# The mid build has no profile helper: copy the head's tests into it.
	cp tests/perf/profile.ts tests/perf/open-project.perf.ts tests/perf/tree.perf.ts lab/mid/tests/perf/
	for v in mid head; do
		run "$v" open-project.perf.ts profile FJADER_PERF_PROFILE=1
		run "$v" tree.perf.ts profile FJADER_PERF_PROFILE=1
	done
fi
# Main chunk sizes.
for v in base mid head; do
	(cd "${DIR[$v]}" && FJADER_BUILD_ID=lab bun run build 2>/dev/null | grep -E 'index-.*\.js|TreePanel' | sed "s/^/LAB size v=$v /")
done
echo "LAB done"
