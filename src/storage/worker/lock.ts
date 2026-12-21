// The project's Web Lock (architecture.md section 6.2): taken before the storage layer is
// installed and held for the worker's lifetime, so that one tab at a time has a project open.

/** Takes the exclusive lock `name`. When another holder has it, calls onWaiting and waits.
 * Resolves with the function that releases it. Ending the worker releases it too. */
export function acquireLock(
	locks: LockManager,
	name: string,
	onWaiting: () => void,
): Promise<() => void> {
	return new Promise((resolve, reject) => {
		let release = () => {}
		const held = new Promise<void>((done) => {
			release = done
		})
		const grant = () => {
			resolve(() => release())
			return held
		}
		locks
			.request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => {
				if (lock) return grant()
				onWaiting()
				locks.request(name, { mode: 'exclusive' }, grant).catch(reject)
				return undefined
			})
			.catch(reject)
	})
}
