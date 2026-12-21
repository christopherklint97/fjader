// The build id (architecture.md section 11): the commit hash, 7 characters long, with a time
// suffix when the working tree is not clean. A container build has no .git and passes the id in
// FJADER_BUILD_ID instead.
import { spawnSync } from 'node:child_process'

export interface BuildIdInputs {
	env: string | undefined
	hash: string | null
	dirty: boolean
	now: Date
}

const HASH_LENGTH = 7

function timeSuffix(now: Date): string {
	// 20261221T204800Z: sortable, and safe in a cache name and a URL.
	return now
		.toISOString()
		.replace(/\.\d+Z$/, 'Z')
		.replace(/[-:]/g, '')
}

export function buildIdFrom({ env, hash, dirty, now }: BuildIdInputs): string {
	const fromEnv = env?.trim()
	if (fromEnv) {
		if (!/^[0-9A-Za-z._-]+$/.test(fromEnv)) {
			throw new Error(`FJADER_BUILD_ID may contain only letters, digits, '.', '_' and '-'`)
		}
		return fromEnv
	}
	if (!hash) return `dev-${timeSuffix(now)}`
	const short = hash.slice(0, HASH_LENGTH)
	return dirty ? `${short}-${timeSuffix(now)}` : short
}

function git(args: string[], cwd: string): string | null {
	const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
	if (result.status !== 0) return null
	return result.stdout.trim()
}

export function resolveBuildId(cwd: string = process.cwd()): string {
	const hash = git(['rev-parse', 'HEAD'], cwd)
	const status = hash ? git(['status', '--porcelain'], cwd) : null
	return buildIdFrom({
		env: process.env.FJADER_BUILD_ID,
		hash,
		dirty: status === null ? false : status.length > 0,
		now: new Date(),
	})
}
