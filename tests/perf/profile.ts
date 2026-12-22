// Lab only (removed before merge): a CPU profile of the main thread around a measured span, and
// the page's timeline, printed when FJADER_PERF_PROFILE is set.
import type { CDPSession, Page } from '@playwright/test'

export const PROFILE = Boolean(process.env.FJADER_PERF_PROFILE)

interface ProfileNode {
	id: number
	callFrame: { functionName: string; url: string; lineNumber: number }
}

export async function startProfile(page: Page): Promise<CDPSession | null> {
	if (!PROFILE) return null
	if (page.context().browser()?.browserType().name() !== 'chromium') return null
	const cdp = await page.context().newCDPSession(page)
	await cdp.send('Profiler.enable')
	await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
	await cdp.send('Profiler.start')
	return cdp
}

export async function stopProfile(cdp: CDPSession | null, label: string): Promise<void> {
	if (!cdp) return
	const { profile } = (await cdp.send('Profiler.stop')) as unknown as {
		profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }
	}
	const byId = new Map(profile.nodes.map((n) => [n.id, n]))
	const self = new Map<string, number>()
	const byFile = new Map<string, number>()
	let total = 0
	profile.samples.forEach((id, i) => {
		const dt = (profile.timeDeltas[i] ?? 0) / 1000
		const f = byId.get(id)?.callFrame
		if (!f) return
		const file = f.url.split('/').pop() || '(native)'
		const key = `${f.functionName || '(anon)'} ${file}:${f.lineNumber + 1}`
		self.set(key, (self.get(key) ?? 0) + dt)
		byFile.set(file, (byFile.get(file) ?? 0) + dt)
		total += dt
	})
	const top = (m: Map<string, number>, n: number) =>
		[...m]
			.sort((a, b) => b[1] - a[1])
			.slice(0, n)
			.map(([k, v]) => `    ${v.toFixed(1).padStart(7)} ms  ${k}`)
			.join('\n')
	console.log(`PROFILE ${label}: ${total.toFixed(1)} ms sampled\n  by file:\n${top(byFile, 8)}`)
	console.log(`  by function (self):\n${top(self, 25)}`)
}

export async function printTimeline(page: Page, label: string): Promise<void> {
	if (!PROFILE) return
	const lines = await page.evaluate(() => {
		const out: string[] = []
		for (const e of performance.getEntriesByType('mark'))
			out.push(`${e.startTime.toFixed(1)} mark ${e.name}`)
		for (const e of performance.getEntriesByType('resource') as PerformanceResourceTiming[])
			out.push(
				`${e.startTime.toFixed(1)}-${e.responseEnd.toFixed(1)} res ${e.name.split('/').pop()}`,
			)
		const nav = performance.getEntriesByType('navigation')[0] as
			| PerformanceNavigationTiming
			| undefined
		if (nav) {
			out.push(`${nav.domInteractive.toFixed(1)} domInteractive`)
			out.push(`${nav.domContentLoadedEventEnd.toFixed(1)} domContentLoaded`)
		}
		return out.sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b))
	})
	console.log(`TIMELINE ${label}:\n  ${lines.join('\n  ')}`)
}
