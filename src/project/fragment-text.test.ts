import { expect, test } from 'bun:test'
import { BODY, docFromYdoc, stateFromDoc, ydocFromStored } from '../model/convert'
import { prose } from '../model/prose'
import { generatedDocs } from '../model/test-docs'
import { plainText, statsOf } from '../model/text'
import { fragmentStats, fragmentText } from './fragment-text'

test('fragmentText and fragmentStats equal plainText and statsOf for generated documents', () => {
	for (const doc of generatedDocs(200, 7)) {
		const ydoc = ydocFromStored(stateFromDoc(doc), [])
		const fragment = ydoc.getXmlFragment(BODY)
		const read = docFromYdoc(ydoc, prose)
		expect(fragmentText(fragment, prose.schema)).toBe(plainText(read))
		expect(fragmentStats(fragment, prose.schema)).toEqual(statsOf(read))
		ydoc.destroy()
	}
})

test('an empty body reads as one empty paragraph', () => {
	const ydoc = ydocFromStored(null, [])
	expect(fragmentStats(ydoc.getXmlFragment(BODY), prose.schema)).toEqual({
		words: 0,
		chars: 0,
		blocks: 1,
	})
})
