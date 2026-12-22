// The messages client.ts and the storage worker exchange (architecture.md section 6.3). Requests
// get exactly one response; notifications get none; events flow from the worker.
import type { StorageError, StorageEvent } from './protocol'

export type ToWorker =
	| { kind: 'request'; id: number; method: string; args: unknown[] }
	| { kind: 'notify'; method: 'appendUpdate' | 'appendUpdates' | 'closeDoc'; args: unknown[] }
	/** Test hooks; the worker answers them only in the harness build. */
	| { kind: 'debug'; id: number; op: string; args: unknown[] }

export type FromWorker =
	| { kind: 'response'; id: number; ok: true; value: unknown }
	| { kind: 'response'; id: number; ok: false; error: StorageError }
	| { kind: 'event'; event: StorageEvent }
