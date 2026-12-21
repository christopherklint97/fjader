// The stub every not-yet-built handler starts as (architecture.md section 6.3).
import { failure } from '../errors'

export async function notImplemented(name: string): Promise<never> {
	throw failure('not-implemented', `${name} is not implemented yet`)
}
