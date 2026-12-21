// scripts/deploy.sh with docker, git, curl, gh and date replaced by the stubs in deploy-stubs/ on
// PATH: no container, registry or network is touched. The stubs keep a fake host in a state
// directory: image tags, published registry images, the running container and the build id each
// image serves.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const remoteKey = (sha: string) => `ghcr.io_owner_fjader_sha-${sha}`
const REMOTE_B = remoteKey(SHA_B)

/** Terminal colour codes, which deploy.sh prints. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

let root: string
let state: string

function write(file: string, content: string) {
	mkdirSync(path.dirname(file), { recursive: true })
	writeFileSync(file, content)
}

/** An image with an id, the build id in its label, and the build id it actually serves. */
function image(id: string, label: string, serves = label) {
	write(path.join(state, 'label', id), `${label}\n`)
	write(path.join(state, 'serves', id), serves)
}

const tags = () =>
	Object.fromEntries(
		readdirSync(path.join(state, 'tags')).map((t) => [
			t,
			readFileSync(path.join(state, 'tags', t), 'utf8').trim(),
		]),
	)
const log = () => readFileSync(path.join(state, 'log'), 'utf8')
const running = () => readFileSync(path.join(state, 'container'), 'utf8').trim()

function deploy(...args: string[]) {
	return deployWith({}, ...args)
}

function deployWith(env: Record<string, string>, ...args: string[]) {
	const result = Bun.spawnSync(
		['bash', path.join(root, 'checkout', 'scripts', 'deploy.sh'), ...args],
		{
			env: {
				PATH: `${path.join(import.meta.dir, 'deploy-stubs')}:/usr/bin:/bin`,
				HOME: root,
				STUB_STATE: state,
				DEPLOY_CI_INTERVAL: '0',
				DEPLOY_HEALTH_TRIES: '3',
				DEPLOY_HEALTH_INTERVAL: '0',
				...env,
			},
		},
	)
	return {
		code: result.exitCode,
		out: `${result.stdout.toString()}${result.stderr.toString()}`.replace(ANSI, ''),
	}
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-deploy-'))
	state = path.join(root, 'state')
	for (const dir of ['tags', 'remote', 'pending', 'label', 'serves', 'check-fails']) {
		mkdirSync(path.join(state, dir), { recursive: true })
	}
	const checkout = path.join(root, 'checkout')
	mkdirSync(path.join(checkout, 'scripts'), { recursive: true })
	for (const script of ['deploy.sh', 'ci-plan.sh']) {
		copyFileSync(path.join(import.meta.dir, script), path.join(checkout, 'scripts', script))
	}
	write(path.join(checkout, '.env'), 'FJADER_PORT=18080\nFJADER_URL="https://fjader.example"\n')

	// Build A runs; origin/main is commit B, whose image CI has published.
	image('id-a', SHA_A.slice(0, 7))
	write(path.join(state, 'tags', 'fjader_latest'), 'id-a')
	write(path.join(state, 'container'), 'id-a')
	write(path.join(state, 'head'), SHA_A)
	write(path.join(state, 'origin-main'), SHA_B)
	write(path.join(state, 'remote', REMOTE_B), 'id-b')
})

afterEach(() => {
	rmSync(root, { recursive: true, force: true })
})

describe('deploy.sh', () => {
	test('deploys origin/main: rollback tag, latest, healthy, site checked', () => {
		image('id-b', 'bbbbbbb')
		const { code, out } = deploy('--wait')
		expect(code, out).toBe(0)
		expect(running()).toBe('id-b')
		expect(tags()).toEqual({
			fjader_latest: 'id-b',
			'fjader_rollback-deploy-20261221-120010': 'id-a',
		})
		expect(out).toContain('healthy: {"ok":true,"buildId":"bbbbbbb"}')
		expect(out).toContain(
			'rollback: ./scripts/deploy.sh --rollback rollback-deploy-20261221-120010',
		)
		expect(log()).toContain(`docker pull -q ghcr.io/owner/fjader:sha-${SHA_B}`)
		expect(log()).toContain(
			'--entrypoint bun fjader:latest scripts/check-deploy.ts --build-id bbbbbbb https://fjader.example',
		)
	})

	test('a failed health check prints the rollback command and exits non-zero, without rolling back', () => {
		image('id-b', 'bbbbbbb', 'stale00')
		const { code, out } = deploy('--wait')
		expect(code).not.toBe(0)
		expect(running()).toBe('id-b')
		expect(out).toContain(
			'rollback: ./scripts/deploy.sh --rollback rollback-deploy-20261221-120010',
		)
		// The site check never ran for the unhealthy build.
		expect(log()).not.toContain('check-deploy.ts')
		// The printed command restores the previous build.
		const rollback = deploy('--rollback', 'rollback-deploy-20261221-120010')
		expect(rollback.code, rollback.out).toBe(0)
		expect(running()).toBe('id-a')
	})

	test('a failed check-deploy prints the rollback command and exits non-zero', () => {
		image('id-b', 'bbbbbbb')
		write(path.join(state, 'check-fails', 'id-b'), '')
		const { code, out } = deploy('--wait')
		expect(code).not.toBe(0)
		expect(out).toContain('FAIL check')
		expect(out).toContain('rollback: ./scripts/deploy.sh --rollback rollback-deploy-')
	})

	test('--rollback puts the newest rollback image back; --rollback <tag> a given one', () => {
		image('id-b', 'bbbbbbb')
		image('id-old', 'ccccccc')
		write(path.join(state, 'tags', 'fjader_rollback-deploy-20261201-090000'), 'id-old')
		write(path.join(state, 'tags', 'fjader_rollback-deploy-20261214-090000'), 'id-b')
		let { code, out } = deploy('--rollback')
		expect(code, out).toBe(0)
		expect(running()).toBe('id-b')
		expect(out).toContain('healthy: {"ok":true,"buildId":"bbbbbbb"}')
		;({ code, out } = deploy('--rollback', 'fjader:rollback-deploy-20261201-090000'))
		expect(code, out).toBe(0)
		expect(running()).toBe('id-old')
		expect(deploy('--rollback', 'rollback-deploy-nope').code).not.toBe(0)
		expect(running()).toBe('id-old')
	})

	test('--wait waits for CI to publish the image', () => {
		image('id-b', 'bbbbbbb')
		rmSync(path.join(state, 'remote', REMOTE_B))
		write(path.join(state, 'pending', REMOTE_B), 'id-b')
		write(path.join(state, 'publish-after'), '3')
		const { code, out } = deploy('--wait')
		expect(code, out).toBe(0)
		expect(out).toContain('waiting for CI to publish')
		expect(running()).toBe('id-b')
	})

	test('without --wait, a missing image stops before changing anything', () => {
		rmSync(path.join(state, 'remote', REMOTE_B))
		const { code, out } = deploy()
		expect(code).not.toBe(0)
		expect(out).toContain('retry with --wait')
		expect(running()).toBe('id-a')
		expect(tags()).toEqual({ fjader_latest: 'id-a' })
	})

	test('after docs-only commits, deploys the newest commit that has an image', () => {
		// origin/main is C (docs only, no image); B before it has one.
		image('id-b', 'bbbbbbb')
		write(path.join(state, 'origin-main'), SHA_C)
		write(path.join(state, 'history'), `${SHA_C}\n${SHA_B}\n${SHA_A}\n`)
		write(path.join(state, 'changed'), 'docs/hosting.md\nREADME.md\n')
		const { code, out } = deploy('--wait')
		expect(code, out).toBe(0)
		expect(out).toContain('ccccccc changed only docs; its newest image is bbbbbbb')
		expect(running()).toBe('id-b')
		// Run again: B already runs, so nothing changes.
		const again = deploy('--wait')
		expect(again.code, again.out).toBe(0)
		expect(again.out).toContain('already running bbbbbbb')
		expect(Object.keys(tags()).filter((t) => t.includes('rollback-deploy-'))).toHaveLength(1)
	})

	test('after a code commit without an image yet, does not fall back to an older image', () => {
		image('id-b', 'bbbbbbb')
		write(path.join(state, 'origin-main'), SHA_C)
		write(path.join(state, 'history'), `${SHA_C}\n${SHA_B}\n${SHA_A}\n`)
		write(path.join(state, 'changed'), 'src/app.tsx\n')
		const { code, out } = deploy()
		expect(code).not.toBe(0)
		expect(out).toContain('retry with --wait')
		expect(running()).toBe('id-a')
	})

	test('--no-pull deploys the checked-out HEAD', () => {
		image('id-b', 'bbbbbbb')
		write(path.join(state, 'head'), SHA_B)
		write(path.join(state, 'origin-main'), SHA_C)
		const { code, out } = deploy('--no-pull')
		expect(code, out).toBe(0)
		expect(running()).toBe('id-b')
		expect(log()).not.toContain('pulled')
	})

	test('without FJADER_URL, checks the site on the loopback port', () => {
		image('id-b', 'bbbbbbb')
		write(
			path.join(root, 'checkout', '.env'),
			'# settings\nexport FJADER_PORT=18081 # the proxy forwards here\n',
		)
		const { code, out } = deploy('--wait')
		expect(code, out).toBe(0)
		expect(out).toContain('waiting for http://127.0.0.1:18081/healthz')
		expect(log()).toContain('--build-id bbbbbbb http://127.0.0.1:18081')
	})

	test('reads quoted values from .env, and the environment wins', () => {
		image('id-b', 'bbbbbbb')
		write(
			path.join(root, 'checkout', '.env'),
			'FJADER_PORT=\'18082\'\nFJADER_URL="https://a.example" # comment\n',
		)
		const { code, out } = deployWith({ FJADER_URL: 'https://b.example' }, '--wait')
		expect(code, out).toBe(0)
		expect(out).toContain('http://127.0.0.1:18082/healthz')
		expect(log()).toContain('--build-id bbbbbbb https://b.example')
	})

	test('reuses the rollback tag the running image already has', () => {
		image('id-b', 'bbbbbbb')
		write(path.join(state, 'tags', 'fjader_rollback-deploy-20261214-090000'), 'id-a')
		const { code, out } = deploy('--wait')
		expect(code, out).toBe(0)
		expect(out).toContain('--rollback rollback-deploy-20261214-090000')
		expect(tags()).toEqual({
			fjader_latest: 'id-b',
			'fjader_rollback-deploy-20261214-090000': 'id-a',
		})
	})

	test('keeps the rollback tags of the newest five images', () => {
		image('id-b', 'bbbbbbb')
		for (let day = 1; day <= 6; day++) {
			write(
				path.join(
					state,
					'tags',
					`fjader_rollback-deploy-202612${String(day).padStart(2, '0')}-090000`,
				),
				`id-old${day}`,
			)
		}
		// A second tag of the image of day 6 counts as the same image.
		write(path.join(state, 'tags', 'fjader_rollback-deploy-20261206-080000'), 'id-old6')
		expect(deploy('--wait').code).toBe(0)
		const kept = Object.keys(tags())
			.filter((t) => t.includes('rollback-deploy-'))
			.sort()
		expect(kept).toEqual([
			'fjader_rollback-deploy-20261203-090000',
			'fjader_rollback-deploy-20261204-090000',
			'fjader_rollback-deploy-20261205-090000',
			'fjader_rollback-deploy-20261206-080000',
			'fjader_rollback-deploy-20261206-090000',
			'fjader_rollback-deploy-20261221-120010',
		])
	})

	test('refuses to run from a worktree, and without .env', () => {
		write(path.join(state, 'worktree'), '')
		let result = deploy()
		expect(result.code).not.toBe(0)
		expect(result.out).toContain('not a worktree')
		rmSync(path.join(state, 'worktree'))
		rmSync(path.join(root, 'checkout', '.env'))
		result = deploy()
		expect(result.code).not.toBe(0)
		expect(result.out).toContain('.env missing')
		expect(existsSync(path.join(state, 'log'))).toBe(false)
	})

	test('-h prints the usage', () => {
		const { code, out } = deploy('-h')
		expect(code).toBe(0)
		expect(out).toContain('--rollback [tag]')
	})
})
