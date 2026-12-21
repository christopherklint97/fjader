import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	BEFORE_RELOAD_LIMIT_MS,
	beforeReload,
	onHidden,
	reloadApp,
	runBeforeReload,
} from './lifecycle'

// A minimal stand-in for the browser globals the module uses.
const saved = {
	document: globalThis.document,
	window: globalThis.window,
	location: globalThis.location,
}
let reloads = 0
let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
	reloads = 0
	visibility = 'visible'
	const doc = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState }
	Object.defineProperty(doc, 'visibilityState', { get: () => visibility })
	Object.assign(globalThis, {
		document: doc,
		window: new EventTarget(),
		location: {
			reload: () => {
				reloads++
			},
		},
	})
})

afterEach(() => {
	Object.assign(globalThis, saved)
})

describe('onHidden', () => {
	test('fires on visibilitychange to hidden and on pagehide, until removed', () => {
		let calls = 0
		const off = onHidden(() => {
			calls++
		})
		document.dispatchEvent(new Event('visibilitychange'))
		expect(calls).toBe(0)
		visibility = 'hidden'
		document.dispatchEvent(new Event('visibilitychange'))
		window.dispatchEvent(new Event('pagehide'))
		expect(calls).toBe(2)
		off()
		window.dispatchEvent(new Event('pagehide'))
		expect(calls).toBe(2)
	})
})

describe('reloadApp', () => {
	test('awaits beforeReload callbacks, then reloads', async () => {
		const order: string[] = []
		const off = beforeReload(async () => {
			await Bun.sleep(10)
			order.push('flushed')
		})
		void reloadApp()
		await Bun.sleep(50)
		order.push(`reloads=${reloads}`)
		expect(order).toEqual(['flushed', 'reloads=1'])
		off()
	})

	test('does not wait longer than the limit for a callback that hangs or fails', async () => {
		const offHang = beforeReload(() => new Promise(() => {}))
		const offFail = beforeReload(async () => {
			throw new Error('flush failed')
		})
		const started = performance.now()
		void reloadApp()
		while (reloads === 0 && performance.now() - started < 2000) await Bun.sleep(10)
		const waited = performance.now() - started
		expect(reloads).toBe(1)
		expect(waited).toBeGreaterThanOrEqual(BEFORE_RELOAD_LIMIT_MS - 5)
		expect(waited).toBeLessThan(BEFORE_RELOAD_LIMIT_MS + 400)
		offHang()
		offFail()
	})
})

describe('runBeforeReload', () => {
	test('awaits every callback and does not reload', async () => {
		const done: string[] = []
		const offA = beforeReload(async () => {
			await Bun.sleep(20)
			done.push('a')
		})
		const offB = beforeReload(async () => {
			await Bun.sleep(5)
			done.push('b')
		})
		await runBeforeReload()
		expect(done.sort()).toEqual(['a', 'b'])
		expect(reloads).toBe(0)
		offA()
		offB()
	})
})
