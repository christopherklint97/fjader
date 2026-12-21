import { en, type MessageKey } from './en'

export type { MessageKey }

export type MessageParams = Record<string, string | number>

/** The message for key, with each {name} replaced by params[name]. A key that is not in the
 * catalogue is a type error. */
export function t(key: MessageKey, params?: MessageParams): string {
	const message: string = en[key]
	if (!params) return message
	return message.replace(/\{(\w+)\}/g, (whole, name: string) =>
		name in params ? String(params[name]) : whole,
	)
}
