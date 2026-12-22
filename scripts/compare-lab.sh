#!/usr/bin/env bash
# Lab only (removed before merge): tests/perf/compare.ts on this runner as is, then with about 30%
# added to each compared path in this build only (30% of this runner's own median for it).
set -uo pipefail
med() { sort -n | awk '{a[NR]=$1} END {print (NR%2 ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2)}'; }
bun tests/perf/compare.ts base 5 | tee normal.log
normal=$?
open=$(grep 'head open-project-to-stores:' normal.log | awk '{print $NF}' | med)
tree=$(grep 'head tree-open:' normal.log | awk '{print $NF}' | med)
slow_open=$(awk "BEGIN {print int($open * 0.3)}")
slow_tree=$(awk "BEGIN {print int($tree * 0.3)}")
FJADER_COMPARE_HEAD_ENV="FJADER_PERF_SLOWDOWN_MS=$slow_open FJADER_PERF_SLOWDOWN_MS_TREE=$slow_tree" \
	bun tests/perf/compare.ts base 5 | tee slow.log
slow=$?
echo "LAB result: as is exit $normal; slowed by $slow_open / $slow_tree ms exit $slow"
