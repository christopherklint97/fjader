import { expect, test } from 'bun:test'
import { prose } from '../model/prose'
import { en } from './en'

test('every block command of the prose profile has a message', () => {
	for (const command of prose.blockCommands) expect(Object.keys(en)).toContain(command.labelKey)
})
