// A WorkerEnv over Bun's SQLite and a temporary directory, for unit tests and the fixture
// generator. Locks are held in memory, shared by every env made from the same LockTable.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ProjectId } from '../../../model/types'
import { openBunDatabase, openBunInMemory } from '../bun-db'
import type { Db } from '../db'
import type { WorkerEnv } from '../env'

/** Exclusive locks by name, with waiters in arrival order. */
export class LockTable {
	private held = new Set<string>()
	private waiters = new Map<string, (() => void)[]>()

	isHeld(name: string): boolean {
		return this.held.has(name)
	}

	async acquire(name: string, onWaiting: () => void): Promise<() => void> {
		if (this.held.has(name)) {
			onWaiting()
			await new Promise<void>((resolve) => {
				const list = this.waiters.get(name) ?? []
				list.push(resolve)
				this.waiters.set(name, list)
			})
		}
		this.held.add(name)
		let released = false
		return () => {
			if (released) return
			released = true
			const next = this.waiters.get(name)?.shift()
			if (next) next()
			else this.held.delete(name)
		}
	}
}

export interface NodeEnv extends WorkerEnv {
	root: string
	/** The current time; tests may set it. */
	clock: { now: number | null }
	dbFile(projectId: ProjectId): string
	/** Every Db this env opened, newest last; a test may wrap the next one. */
	wrap: ((db: Db) => Db) | null
}

export function nodeEnv(root: string, locks = new LockTable()): NodeEnv {
	const dir = (id: ProjectId) => path.join(root, 'projects', id)
	const dbFile = (id: ProjectId) => path.join(dir(id), 'db', 'project.db')
	const env: NodeEnv = {
		root,
		clock: { now: null },
		wrap: null,
		dbFile,
		async available() {
			return true
		},
		lock(projectId, onWaiting) {
			return locks.acquire(`fjader:project:${projectId}`, onWaiting)
		},
		async exists(projectId) {
			return existsSync(dbFile(projectId))
		},
		async openDatabase(projectId) {
			mkdirSync(path.dirname(dbFile(projectId)), { recursive: true })
			const db = openBunDatabase(dbFile(projectId))
			return env.wrap ? env.wrap(db) : db
		},
		async importDatabase(projectId, bytes) {
			mkdirSync(path.dirname(dbFile(projectId)), { recursive: true })
			writeFileSync(dbFile(projectId), bytes)
		},
		async release() {},
		async removeProject(projectId) {
			rmSync(dir(projectId), { recursive: true, force: true })
		},
		async writeFile(projectId, name, data) {
			mkdirSync(dir(projectId), { recursive: true })
			writeFileSync(path.join(dir(projectId), name), data)
		},
		async readFile(projectId, name) {
			const file = path.join(dir(projectId), name)
			return existsSync(file) ? new Uint8Array(readFileSync(file)) : null
		},
		async readDatabaseFiles(projectId) {
			const file = dbFile(projectId)
			if (!existsSync(file)) return null
			const wal = `${file}-wal`
			return {
				main: new Uint8Array(readFileSync(file)),
				wal: existsSync(wal) ? new Uint8Array(readFileSync(wal)) : null,
			}
		},
		async openInMemory(bytes) {
			return openBunInMemory(bytes)
		},
		now() {
			return env.clock.now ?? Date.now()
		},
	}
	return env
}
