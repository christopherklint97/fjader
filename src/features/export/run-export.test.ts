import { afterEach, describe, expect, test } from 'bun:test'
import { stateFromDoc } from '../../model/convert'
import { prose } from '../../model/prose'
import type { NodeRow } from '../../model/types'
import type { ManuscriptSource } from './manuscript'
import { exportDocx, exportFileName } from './run-export'

const realWorker = globalThis.Worker
afterEach(() => {
	globalThis.Worker = realWorker
})

const doc = prose.schema.node('doc', null, [
	prose.schema.node('paragraph', null, [prose.schema.text('hello there')]),
])
const scene: NodeRow = {
	id: 's1',
	parentId: null,
	ord: 'a0',
	kind: 'scene',
	title: 'S',
	synopsis: '',
	status: 'none',
	labels: [],
	words: 2,
	chars: 11,
	blocks: 1,
	createdAt: 0,
	updatedAt: 0,
	trashedAt: null,
}
const source: ManuscriptSource = {
	profile: prose,
	storage: {
		openDocs: async (ids) =>
			ids.map((sceneId) => ({ sceneId, state: stateFromDoc(doc), updates: [], lastSeq: 0 })),
	},
	store: {
		meta: () => ({ title: 'T', lang: 'en' }) as ReturnType<ManuscriptSource['store']['meta']>,
		children: (parentId) => (parentId === null ? [scene] : []),
	},
}
const info = {
	byline: '',
	contact: '',
	surname: '',
	titleKeyword: '',
	font: 'modern' as const,
	endMark: false,
}

function fakeWorker() {
	const log = { terminated: 0, posted: 0 }
	globalThis.Worker = class {
		onmessage: unknown
		postMessage() {
			log.posted++
		}
		terminate() {
			log.terminated++
		}
	} as unknown as typeof Worker
	return log
}

describe('exportDocx', () => {
	test('aborting while the worker builds terminates it and rejects', async () => {
		const log = fakeWorker()
		const controller = new AbortController()
		const phases: string[] = []
		const run = exportDocx(
			source,
			info,
			(p) => {
				phases.push(p.phase)
				if (p.phase === 'building') queueMicrotask(() => controller.abort(new Error('stop')))
			},
			controller.signal,
		)
		await expect(run).rejects.toThrow('stop')
		expect(phases).toContain('building')
		expect(log.posted).toBe(1)
		expect(log.terminated).toBe(1)
	})

	test('aborting before the build starts never creates a worker', async () => {
		const log = fakeWorker()
		const controller = new AbortController()
		controller.abort(new Error('early'))
		await expect(exportDocx(source, info, () => {}, controller.signal)).rejects.toThrow('early')
		expect(log.posted).toBe(0)
	})
})

describe('exportFileName', () => {
	test('drops characters file systems refuse', () => {
		expect(exportFileName('Stars: a/b?')).toBe('Stars ab.docx')
		expect(exportFileName('   ')).toBe('Manuscript.docx')
	})
})
