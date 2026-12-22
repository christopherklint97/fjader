// The storage worker's entry (architecture.md section 6): the browser environment around the
// message loop of index.ts. client.ts starts it as a module worker.

import type { ToWorker } from '../messages'
import { debugHook } from './debug'
import { lockName, type WorkerEnv } from './env'
import { noFaults, withFaults } from './faults'
import { opfsAvailable, readFile, removeProject, writeFile } from './files'
import { createWorker } from './index'
import { acquireLock } from './lock'
import {
	databaseExists,
	importDatabase,
	openDatabase,
	openInMemory,
	readDatabaseFiles,
	releaseDatabase,
	removeDatabase,
} from './sqlite'

interface WorkerScope {
	postMessage(message: unknown, transfer: Transferable[]): void
	addEventListener(type: 'message', listener: (event: MessageEvent<ToWorker>) => void): void
}
const scope = self as unknown as WorkerScope

// A build-time constant: true only in the test harness build (vite.harness.config.ts). In the
// app's build it is false, and the test hooks are dropped from the bundle.
const harness = __FJADER_HARNESS__
const faults = noFaults()
const timings: number[] = []

const env: WorkerEnv = {
	available: opfsAvailable,
	lock: (projectId, onWaiting) => acquireLock(navigator.locks, lockName(projectId), onWaiting),
	exists: databaseExists,
	async openDatabase(projectId) {
		const db = await openDatabase(projectId)
		return harness ? withFaults(db, faults) : db
	},
	importDatabase,
	release: releaseDatabase,
	async removeProject(projectId) {
		await removeDatabase(projectId)
		await removeProject(projectId)
	},
	writeFile,
	readFile,
	readDatabaseFiles,
	openInMemory,
	now: () => Date.now(),
}

const worker = createWorker(
	env,
	(message, transfer) => scope.postMessage(message, transfer),
	harness ? { onBatch: (ms) => timings.push(ms) } : {},
	harness ? debugHook(faults, timings) : undefined,
)
scope.addEventListener('message', (event) => worker.receive(event.data))
