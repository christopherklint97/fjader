// Test hooks of the harness build (docs/specs/03-storage-worker.md, "Acceptance criteria"):
// raw SQL for checks, injected commit failures, and the write-batch timings. entry.ts installs
// them only in the harness build, so the app's build contains none of this.
import { failure } from './errors'
import type { Faults } from './faults'
import type { DebugHook } from './index'

export function debugHook(faults: Faults, timings: number[]): DebugHook {
	return async (session, op, args) => {
		switch (op) {
			case 'sql': {
				if (!session) throw failure('invalid', 'no project is open')
				return session.db.all(String(args[0]), (args[1] ?? []) as never)
			}
			case 'fail-commits':
				faults.failCommits = Number(args[0] ?? 0)
				return null
			case 'timings':
				return timings.splice(0)
			default:
				throw failure('invalid', `unknown test hook ${op}`)
		}
	}
}
